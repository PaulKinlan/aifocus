import test from "node:test";
import assert from "node:assert/strict";
import { resetAccessCache } from "../functions/_lib/access.js";
import {
  EDITOR_MODELS,
  extractJsonObject,
  generateDraftMetadata,
  runEditorAssist,
} from "../functions/_lib/drafts-ai.js";
import { onRequestPost } from "../functions/api/admin/drafts/ai.js";
import { AUD, makeSigner, ORIGIN, TEAM } from "./helpers/reader-fixtures.mjs";

const untouchable = (name) =>
  new Proxy(
    {},
    {
      get(_, key) {
        throw new Error(`${name}.${String(key)} was accessed before Access verification`);
      },
    },
  );

function makeFakeDb() {
  const actions = [];
  return {
    actions,
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async run() {
              actions.push({ sql, params });
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

async function withAccessEnv(extra = {}) {
  const signer = await makeSigner();
  return {
    signer,
    env: {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      ...extra,
    },
  };
}

async function signedPost(signer, body, origin = ORIGIN) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = await signer.sign({
    email: "paul@aifoc.us",
    aud: [AUD],
    iss: `https://${TEAM}`,
    iat: nowSec,
    exp: nowSec + 300,
  });
  return new Request(`${ORIGIN}/api/admin/drafts/ai`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      "Cf-Access-Jwt-Assertion": token,
    },
    body: JSON.stringify(body),
  });
}

test("POST /api/admin/drafts/ai rejects unauthenticated requests before touching bindings", async () => {
  resetAccessCache();
  const res = await onRequestPost({
    request: new Request(`${ORIGIN}/api/admin/drafts/ai`, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "metadata", body: "Enough text to pass length checks." }),
    }),
    env: {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      AI: untouchable("AI"),
      READER_DB: untouchable("READER_DB"),
    },
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
});

test("POST /api/admin/drafts/ai rejects cross-origin requests and missing AI binding", async () => {
  resetAccessCache();
  const { signer, env } = await withAccessEnv({ AI: untouchable("AI") });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = signer.fetchImpl;
  try {
    const crossOrigin = await onRequestPost({
      request: await signedPost(signer, { mode: "metadata", body: "Hello world draft text here." }, "https://evil.example"),
      env,
    });
    assert.equal(crossOrigin.status, 403);

    const noAi = await onRequestPost({
      request: await signedPost(signer, { mode: "metadata", body: "Hello world draft text here." }),
      env: { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD },
    });
    assert.equal(noAi.status, 503);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("extractJsonObject handles raw, fenced, and prose-wrapped JSON", () => {
  assert.deepEqual(extractJsonObject('{"title":"Hi"}'), { title: "Hi" });
  assert.deepEqual(extractJsonObject('```json\n{"title":"Fenced"}\n```'), { title: "Fenced" });
  assert.deepEqual(extractJsonObject('Sure!\n{"critique":"Ok","suggestions":[]}\nDone.'), {
    critique: "Ok",
    suggestions: [],
  });
  assert.equal(extractJsonObject("plain text without braces"), null);
});

test("POST /api/admin/drafts/ai metadata mode parses fenced JSON and audits without storing draft body", async () => {
  resetAccessCache();
  const db = makeFakeDb();
  const { signer, env } = await withAccessEnv({
    READER_DB: db,
    AI: {
      async run(model, input) {
        assert.equal(model, EDITOR_MODELS.deepseek);
        assert.equal(input.reasoning_effort, "low");
        return {
          choices: [
            {
              message: {
                content:
                  '```json\n{"title":"Sharp Title","description":"Concise summary.","alternatives":[{"title":"Alt One","description":"Alt desc"}]}\n```',
              },
            },
          ],
        };
      },
    },
  });

  const prevFetch = globalThis.fetch;
  globalThis.fetch = signer.fetchImpl;
  try {
    const res = await onRequestPost({
      request: await signedPost(signer, {
        mode: "metadata",
        path: "content/posts/my-draft.md",
        body: "SECRET_DRAFT_BODY_SENTINEL This essay explains why local-first web editors matter for durable publishing.",
      }),
      env,
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.title, "Sharp Title");
    assert.equal(data.description, "Concise summary.");
    assert.equal(data.alternatives.length, 1);
    assert.equal(db.actions.length, 1);
    const serializedAudit = JSON.stringify(db.actions[0]);
    assert.match(serializedAudit, /draft_ai_metadata/);
    assert.doesNotMatch(serializedAudit, /SECRET_DRAFT_BODY_SENTINEL/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("runEditorAssist executes DSML tool calls, parses suggestions, and falls back to Llama on error", async () => {
  let round = 0;
  const dsml = `<｜DSML｜ calls>
<｜DSML｜ invoke name="search_corpus">
<｜DSML｜ parameter name="query" string="true">extensible web apps</｜DSML｜ parameter>
<｜DSML｜ parameter name="limit" string="false">3</｜DSML｜ parameter>
</｜DSML｜ invoke>
</｜DSML｜ calls>`;

  const res = await runEditorAssist({
    env: {
      ASSETS: {
        async fetch() {
          return new Response("not found", { status: 404 });
        },
      },
      CORPUS_BUCKET: {
        async list() {
          return { objects: [{ key: "paul-kinlan-me/extensible-web.md", uploaded: new Date().toISOString() }] };
        },
        async get() {
          return {
            async text() {
              return "Extensible web apps keep the core minimal and expose hooks.";
            },
          };
        },
      },
      AI: {
        async run(model, input) {
          round += 1;
          assert.equal(model, EDITOR_MODELS.deepseek);
          if (round === 1) {
            return { choices: [{ message: { content: dsml } }] };
          }
          const toolMsg = input.messages.find((m) => m.role === "tool");
          assert.ok(toolMsg);
          assert.match(toolMsg.content, /extensible-web\.md/);
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    critique: "Strong draft; tighten the opening sentence.",
                    suggestions: [
                      {
                        originalText: "This is a very long opening sentence.",
                        suggestedText: "This opening is direct.",
                        rationale: "Removes filler words.",
                      },
                    ],
                    followUpPrompts: ["Tighten the conclusion", "Check all internal links"],
                  }),
                },
              },
            ],
          };
        },
      },
    },
    origin: ORIGIN,
    title: "Draft title",
    body: "This is a very long opening sentence. More details follow.",
    userMessage: "Review and link to related corpus notes.",
  });

  assert.equal(res.ok, true);
  assert.equal(res.model, EDITOR_MODELS.deepseek);
  assert.deepEqual(res.toolsUsed, ["search_corpus"]);
  assert.equal(res.suggestions.length, 1);
  assert.equal(res.suggestions[0].originalText, "This is a very long opening sentence.");
  assert.equal(res.followUpPrompts.length, 2);

  // Fallback to Llama 3.3 70B when DeepSeek throws; non-JSON text degrades gracefully
  const fallback = await runEditorAssist({
    env: {
      AI: {
        async run(model) {
          if (model === EDITOR_MODELS.deepseek) throw new Error("upstream timeout");
          assert.equal(model, EDITOR_MODELS.llama);
          return { response: "Plain-text critique fallback without JSON." };
        },
      },
    },
    origin: ORIGIN,
    body: "Draft text here.",
    userMessage: "Give feedback.",
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.model, EDITOR_MODELS.llama);
  assert.equal(fallback.critique, "Plain-text critique fallback without JSON.");
  assert.deepEqual(fallback.suggestions, []);

  // Metadata rejects tiny drafts
  const tooShort = await generateDraftMetadata({
    env: { AI: { async run() { return {}; } } },
    body: "Too short",
  });
  assert.equal(tooShort.ok, false);
  assert.equal(tooShort.status, 400);
});
