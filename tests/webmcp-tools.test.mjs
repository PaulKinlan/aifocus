// aifocus-mbs0: the WebMCP tools run in a page where the caller is a model,
// and inputSchema is an annotation no handler enforces - so each execute()
// must police its own arguments (the guard read_article's url check already
// carried). These tests drive the registered tool objects directly, with a
// non-conforming agent's wrong-typed arguments, and pin that the failure is
// a named message instead of an opaque TypeError or a silently wrong result.
import test from "node:test";
import assert from "node:assert/strict";
import { registerTools } from "../assets/js/webmcp.js";

const INDEX = {
  articles: [
    { title: "A reader state primer", url: "/reader-state-primer/", date: "2026-11-01", summary: "How reader state is fetched." },
    { title: "Reading the edge cache", url: "/edge-cache/", date: "2026-11-02", summary: "What varies and what does not." },
    { title: "A reader's notes", url: "/readers-notes/", date: "2026-11-03", summary: "Notes and annotations." },
    { title: "Something unrelated", url: "/unrelated/", date: "2026-11-04", summary: "Nothing about readers." },
    { title: "Also unrelated", url: "/also-unrelated/", date: "2026-11-05", summary: "Still nothing." },
  ],
};

// loadArticleIndex memoizes its fetch for the whole process, so the stub is
// installed once and every test sees the same index. /api/search is made to
// fail so search_articles exercises the keyword fallback (matchArticles),
// which is the path a wrong-typed query used to crash.
globalThis.fetch = async (url, opts = {}) => {
  const target = String(url);
  if (target.startsWith("/index.json")) {
    return { ok: true, json: async () => INDEX };
  }
  if (target === "/_fabric" || target === "/stats/_fabric" || target === "/browser-changes/_fabric") {
    return {
      ok: true,
      json: async () => ({ app: `https://aifoc.us${target.replace(/_fabric$/, "")}`, version: "abc1234" }),
    };
  }
  if (target.endsWith("/_fabric/inbox") && opts.method === "POST") {
    return {
      ok: true,
      headers: new Headers({ Location: "/_fabric/inbox/00000000-0000-4000-8000-000000000001" }),
      text: async () => "Received by inbox.",
    };
  }
  if (target.endsWith("/_fabric/pull-requests") && opts.method === "POST") {
    return {
      ok: true,
      json: async () => ({
        id: 7,
        status: "Sent. The owner will review it.",
        statusUrl: "https://aifoc.us/_fabric/pull-requests/status/00000000-0000-4000-8000-000000000002",
      }),
    };
  }
  throw new Error(`/api/search unavailable (test stub): ${url}`);
};

const tools = (() => {
  const captured = new Map();
  registerTools({ registerTool: (tool) => captured.set(tool.name, tool) });
  return captured;
})();

const resultText = (result) => result.content[0].text;
const resultListCount = (result) => JSON.parse(resultText(result)).count;

// contact_paul touches window.confirm and window.location; stub both for the
// duration of one test and put the globals back afterwards.
const withWindow = (confirmImpl, fn) => {
  const previous = globalThis.window;
  const calls = { confirm: [], href: null };
  globalThis.window = {
    confirm: (text) => {
      calls.confirm.push(text);
      return confirmImpl(text);
    },
    location: {},
  };
  Object.defineProperty(globalThis.window.location, "href", {
    set(v) {
      calls.href = v;
    },
    get() {
      return calls.href;
    },
  });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }).then(() => calls);
};

const approvingAgent = { requestUserInteraction: async (fn) => fn() };

test("list_articles coerces a wrong-typed limit instead of silently emptying or tail-truncating", async () => {
  const list = tools.get("list_articles");
  // 'abc' used to slice to an empty list; the schema default is 20 -> all 5.
  assert.equal(resultListCount(await list.execute({ limit: "abc" })), 5);
  // -2 used to truncate from the end (3 of 5); clamped into the schema range.
  assert.equal(resultListCount(await list.execute({ limit: -2 })), 1);
  // Non-integers coerce (parseInt), still clamped.
  assert.equal(resultListCount(await list.execute({ limit: 2.9 })), 2);
  // Absent limit keeps the schema default.
  assert.equal(resultListCount(await list.execute({})), 5);
});

test("search_articles rejects a non-string query with a message, not a TypeError", async () => {
  const search = tools.get("search_articles");
  for (const query of [42, null, {}, ""]) {
    const result = await search.execute({ query });
    assert.match(resultText(result), /non-empty query string/, `query: ${String(query)}`);
  }
});

test("search_articles still searches with a validated query and a coerced limit", async () => {
  const search = tools.get("search_articles");
  const parsed = JSON.parse(resultText(await search.execute({ query: "reader", limit: "2" })));
  assert.equal(parsed.source, "keyword");
  assert.ok(parsed.count <= 2, `limit coerces: got ${parsed.count}`);
  assert.ok(parsed.matches.every((m) => m.title.toLowerCase().includes("reader") || m.summary.toLowerCase().includes("reader")));
});

test("contact_paul rejects wrong-typed arguments without prompting or opening a mail client", async () => {
  const contact = tools.get("contact_paul");
  const calls = await withWindow(
    () => assert.fail("confirm must not be called for invalid arguments"),
    async () => {
      for (const args of [{ subject: 42, body: "x" }, { subject: "x", body: null }, { subject: "", body: "x" }]) {
        const result = await contact.execute(args, approvingAgent);
        assert.match(resultText(result), /non-empty subject string and a non-empty body string/);
      }
    },
  );
  assert.equal(calls.confirm.length, 0);
  assert.equal(calls.href, null);
});

test("contact_paul still drafts the mail with validated string arguments", async () => {
  const contact = tools.get("contact_paul");
  const calls = await withWindow(
    (text) => {
      assert.match(text, /Subject: Hello/);
      assert.match(text, /A body/);
      return true;
    },
    () => contact.execute({ subject: "Hello", body: "A body" }, approvingAgent),
  );
  assert.equal(calls.confirm.length, 1);
  assert.equal(calls.href, "mailto:paul@aifoc.us?subject=Hello&body=A+body");
});

test("inspect_fabric validates scope and returns discovery JSON", async () => {
  const inspect = tools.get("inspect_fabric");
  const bad = await inspect.execute({ scope: "/admin" });
  assert.match(resultText(bad), /Invalid scope/);
  const ok = JSON.parse(resultText(await inspect.execute({ scope: "/stats" })));
  assert.equal(ok.version, "abc1234");
  assert.equal(ok.app, "https://aifoc.us/stats/");
});

test("send_fabric_feedback validates inputs and posts after confirmation", async () => {
  const send = tools.get("send_fabric_feedback");
  const badMsg = await send.execute({ message: 123 }, approvingAgent);
  assert.match(resultText(badMsg), /non-empty message string/);
  const badScope = await send.execute({ message: "hi", scope: "/nope" }, approvingAgent);
  assert.match(resultText(badScope), /Invalid scope/);
  const calls = await withWindow(
    () => true,
    async () => {
      const ok = JSON.parse(resultText(await send.execute({ message: "Nice stats" }, approvingAgent)));
      assert.equal(ok.reply, "Received by inbox.");
      assert.equal(ok.location, "/_fabric/inbox/00000000-0000-4000-8000-000000000001");
    },
  );
  assert.equal(calls.confirm.length, 1);
});

test("propose_fabric_change validates inputs and posts PR after confirmation", async () => {
  const propose = tools.get("propose_fabric_change");
  assert.match(resultText(await propose.execute({ note: "" }, approvingAgent)), /non-empty note string/);
  assert.match(
    resultText(await propose.execute({ note: "Fix", changes: [{ path: 42, new: "x" }] }, approvingAgent)),
    /Invalid arguments: changes/,
  );
  const calls = await withWindow(
    () => true,
    async () => {
      const ok = JSON.parse(
        resultText(
          await propose.execute(
            { note: "Fix typo", changes: [{ path: "README.md", old: "a", new: "b" }] },
            approvingAgent,
          ),
        ),
      );
      assert.equal(ok.id, 7);
    },
  );
  assert.equal(calls.confirm.length, 1);
});

test("propose_fabric_change shows the files and edits, bounded, before the note (#115)", async () => {
  const propose = tools.get("propose_fabric_change");
  const changes = [
    { path: "content/posts/a.md", old: "safe", new: "x\u202eevil" + "y".repeat(5000) },
    { path: "functions/_middleware.js", new: null },
    { path: "layouts/new.html", new: "<b>hi</b>" },
  ];
  const calls = await withWindow(
    () => true,
    () => propose.execute({ note: `Fix typo ${"n".repeat(5000)}`, changes }, approvingAgent),
  );
  const [text] = calls.confirm;
  for (const { path } of changes) assert.ok(text.includes(path), path);
  assert.ok(text.includes("Old: safe"));
  assert.ok(text.includes("x\\u{202e}evil"), "hidden characters are shown");
  assert.ok(text.includes("Deletes the file."));
  assert.ok(text.includes("Whole file: <b>hi</b>"));
  assert.ok(text.indexOf("layouts/new.html") < text.indexOf("Note: Fix typo"));
  assert.ok(text.length < 2000, `dialog is ${text.length} characters`);

  const longest = Array.from({ length: 5 }, () => ({ path: "p".repeat(500), old: "o".repeat(500), new: "n".repeat(500) }));
  const bounded = await withWindow(() => false, () => propose.execute({ note: "n".repeat(900), changes: longest }, approvingAgent));
  assert.ok(bounded.confirm[0].length < 2000, `dialog is ${bounded.confirm[0].length} characters`);

  const refused = await withWindow(
    () => assert.fail("must not prompt"),
    async () => {
      const many = Array.from({ length: 6 }, (_, i) => ({ path: `f${i}.md`, new: "x" }));
      assert.match(resultText(await propose.execute({ note: "Fix", changes: many }, approvingAgent)), /Too many changes/);
    },
  );
  assert.equal(refused.confirm.length, 0);
});
