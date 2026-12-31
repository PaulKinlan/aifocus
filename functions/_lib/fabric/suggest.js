// Suggested edits for published essays: GET/POST /<slug>/api/suggest.
//
// An agent that has only an essay's address can propose new words for one
// passage, without finding the source file first. A suggestion is stored as an
// ordinary Fabric pull request, so the rate limits, safety screen, moderator
// email, admin review, and status URL are the same. Nothing is published until
// the owner merges it.

import { applySecurityHeaders } from "../headers.js";
import { json } from "../reader.js";
import { handleFabricRequest } from "./router.js";
import { corsHeaders } from "./security.js";
import { loadManifest, loadSourceText } from "./source.js";

const SUGGEST_ROUTE_RE = /^\/((?:drafts\/)?[a-z0-9][a-z0-9-]*)\/api\/suggest\/?$/i;
const SOURCE_LINE_RE = /^Source: (content\/(?:posts|drafts)\/[a-zA-Z0-9._-]+\.md) \(/gm;
const MAX_BODY_BYTES = 50 * 1024;
const MAX_NOTE_CHARS = 500;

export function parseSuggestRoute(pathname) {
  const match = SUGGEST_ROUTE_RE.exec(String(pathname ?? ""));
  return match ? `/${match[1]}/` : null;
}

// Offset of the first character after the YAML front matter.
export function bodyOffset(source) {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  return match ? match[0].length : 0;
}

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

// Build a `changes` entry that replaces source[start, end). A pull request needs
// `old` to be unique in the whole file, and the front matter often repeats a
// sentence, so whole lines around the text are added until it is. Lines before
// `floor` (the end of the front matter) are never included.
export function uniqueChange(path, source, start, end, newText, floor) {
  let from = start;
  let to = end;
  while (from === to || countOf(source, source.slice(from, to)) > 1) {
    const nextFrom = from > floor ? Math.max(floor, source.lastIndexOf("\n", Math.max(0, from - 2)) + 1) : floor;
    const nextBreak = source.indexOf("\n", to + 1);
    const nextTo = nextBreak === -1 ? source.length : nextBreak;
    if (nextFrom === from && nextTo === to) {
      throw Object.assign(new Error("This text can't be told apart from the page's metadata"), {
        status: 422,
      });
    }
    from = nextFrom;
    to = nextTo;
  }
  return {
    path,
    old: source.slice(from, to),
    new: source.slice(from, start) + newText + source.slice(end, to),
  };
}

export function buildSuggestionChange(path, source, oldText, newText) {
  const floor = bodyOffset(source);
  const body = source.slice(floor);
  const found = countOf(body, oldText);
  if (found !== 1) {
    throw Object.assign(
      new Error(`\`old\` occurs ${found} times in the essay's text. It has to occur exactly once.`),
      { status: 422 },
    );
  }
  const at = floor + body.indexOf(oldText);
  return uniqueChange(path, source, at, at + oldText.length, newText, floor);
}

// The Markdown build of a page exists only when the essay is published, and
// names its source file, so drafts and other pages have no suggestions.
export async function essaySource(env, origin, page) {
  if (!env?.ASSETS?.fetch) return null;
  let markdown;
  try {
    const res = await env.ASSETS.fetch(new Request(new URL(`${page}index.md`, origin)));
    if (!res?.ok) return null;
    markdown = await res.text();
  } catch {
    return null;
  }
  const path = [...markdown.matchAll(SOURCE_LINE_RE)].at(-1)?.[1];
  if (!path) return null;
  const manifest = await loadManifest(env, origin);
  const source = manifest ? await loadSourceText(env, origin, manifest, path) : null;
  return source === null ? null : { path, source };
}

function helpText(origin, page) {
  return [
    `To suggest new words for ${origin}${page}, POST JSON to ${origin}${page}api/suggest:`,
    `{"old": "words that are in \`text\` exactly once, all on one line", "new": "the Markdown to put there, or an empty string to delete them", "note": "why", "from": "who you are", "replyTo": "https://example.com/hook"}.`,
    "`note`, `from` and `replyTo` are optional.",
    "Send one change at a time. You need no account. Paul reviews each suggestion, and nothing changes before that.",
    "The answer has a `statusUrl`, where you can see what came of it.",
    `To change anything else, start at ${origin}/_fabric.`,
  ].join(" ");
}

export async function handleSuggestRequest({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const page = parseSuggestRoute(url.pathname);
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "POST") {
    return json({ error: "Use GET or POST" }, 405, { Allow: "GET, POST" });
  }
  const essay = page ? await essaySource(env, url.origin, page) : null;
  if (!essay) return json({ error: "No essay at this address takes suggestions" }, 404);

  if (method === "GET") {
    return applySecurityHeaders(
      json(
        {
          help: helpText(url.origin, page),
          source: essay.path,
          text: essay.source.slice(bodyOffset(essay.source)),
        },
        200,
        { "X-Robots-Tag": "noindex, nofollow", ...corsHeaders(request) },
      ),
    );
  }

  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return json({ error: "Suggestion exceeds the 50 KB limit" }, 413);
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BODY_BYTES) {
    return json({ error: "Suggestion exceeds the 50 KB limit" }, 413);
  }
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: "Send JSON with `old` and `new`" }, 400);
  }
  const oldText = input?.old;
  const newText = input?.new ?? "";
  if (typeof oldText !== "string" || !oldText.trim() || typeof newText !== "string") {
    return json({ error: "`old` and `new` have to be text, and `old` can't be empty" }, 400);
  }
  if (/[\r\n]/.test(oldText)) {
    return json({ error: "`old` has to be on one line" }, 400);
  }
  if (oldText === newText) {
    return json({ error: "`old` and `new` are the same" }, 400);
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > MAX_NOTE_CHARS) {
    return json({ error: `\`note\` can have up to ${MAX_NOTE_CHARS} characters` }, 400);
  }

  let change;
  try {
    change = buildSuggestionChange(essay.path, essay.source, oldText, newText);
  } catch (err) {
    return json({ error: err.message }, err.status || 400);
  }

  const headers = new Headers({ "Content-Type": "application/json" });
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) headers.set("CF-Connecting-IP", ip);
  return handleFabricRequest({
    env,
    waitUntil,
    request: new Request(new URL("/_fabric/pull-requests", url.origin), {
      method: "POST",
      headers,
      body: JSON.stringify({
        note: `Suggested edit to ${page}${note ? `\n\n${note}` : ""}`,
        base: "live",
        changes: [change],
        ...(typeof input.from === "string" ? { from: input.from } : {}),
        ...(typeof input.replyTo === "string" ? { replyTo: input.replyTo } : {}),
      }),
    }),
  });
}
