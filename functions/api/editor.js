// GET  /api/editor?page=/<slug>/   the Markdown of a published essay
// POST /api/editor  { page, edits: [{ start, old, new }], note? }
//
// Only for the site's author, signed in as on the rest of the site
// (SITE_AUTHOR_IDENTITIES). Saving opens a GitHub pull request limited to that
// essay's file. It can't merge or publish.

import { getSessionUser } from "../_lib/auth.js";
import { saveEssayEdits } from "../_lib/fabric/editor.js";
import { bodyOffset, essaySource } from "../_lib/fabric/suggest.js";
import { isSameOrigin, json } from "../_lib/reader.js";
import { isSiteAuthor } from "../_lib/site-author.js";

const PAGE_RE = /^\/(?:drafts\/)?[a-z0-9][a-z0-9-]*\/$/i;
const MAX_BODY_BYTES = 512 * 1024;

async function author(request, env) {
  const db = env?.READER_DB;
  const user = db ? await getSessionUser(request, db) : null;
  return user && (await isSiteAuthor(env, db, user.id)) ? user : null;
}

export async function onRequestGet({ request, env }) {
  if (!(await author(request, env))) return json({ error: "Forbidden" }, 403);
  const url = new URL(request.url);
  const page = url.searchParams.get("page") ?? "";
  const essay = PAGE_RE.test(page) ? await essaySource(env, url.origin, page) : null;
  if (!essay) return json({ error: "No essay at this address" }, 404);
  return json(
    { page, source: essay.path, text: essay.source.slice(bodyOffset(essay.source)) },
    200,
    { "Cache-Control": "no-store" },
  );
}

export async function onRequestPost({ request, env }) {
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const user = await author(request, env);
  if (!user) return json({ error: "Forbidden" }, 403);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BODY_BYTES) return json({ error: "The edit is too large" }, 413);
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const { origin } = new URL(request.url);
  const page = String(input?.page ?? "");
  const essay = PAGE_RE.test(page) ? await essaySource(env, origin, page) : null;
  if (!essay) return json({ error: "No essay at this address" }, 404);
  try {
    const saved = await saveEssayEdits({
      env,
      origin,
      page,
      essay,
      user,
      edits: input.edits,
      note: input.note,
    });
    return json(saved, 201);
  } catch (err) {
    if (!err.status) console.error("essay editor:", err?.message ?? err);
    return json({ error: err.status ? err.message : "Could not save the edit" }, err.status || 500);
  }
}
