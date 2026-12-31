// GET  /api/admin/drafts        list unlisted /drafts/ pages and draft: true posts
// POST /api/admin/drafts        create, stage (posts -> drafts), or publish (drafts -> posts) via PR
//
// Protected by Cloudflare Access (verifyAccess) + same-origin check on writes.
// Keeps public https://aifoc.us/drafts/ as 404 while giving the owner a private
// index, share links, and one-click PR actions.

import { verifyAccess } from "../../_lib/access.js";
import { mutateFabricPr } from "../../_lib/fabric/admin.js";
import { applyChanges, loadManifest, loadSourceText } from "../../_lib/fabric/source.js";
import { readBoundedBytes } from "../../_lib/read-bounded.js";
import { isSameOrigin, json } from "../../_lib/reader.js";

const MAX_BODY_BYTES = 256 * 1024;
const POST_DRAFT_RE = /^content\/posts\/[a-zA-Z0-9._-]+\.md$/;
const UNLISTED_DRAFT_RE = /^content\/drafts\/[a-zA-Z0-9._-]+\.md$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,120}$/;

function toSlug(text, fallback = "draft") {
  const s = String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return s || fallback;
}

function unquoteScalar(raw) {
  const val = String(raw ?? "").trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    return val.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return val;
}

function splitFrontmatter(source) {
  const text = String(source ?? "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---([ \t]*(?:\r?\n|$))/.exec(text);
  if (!match) return { fm: "", body: text, eol: "\n" };
  const eol = match[0].includes("\r\n") ? "\r\n" : "\n";
  return { fm: match[1], body: text.slice(match[0].length), eol };
}

function parseFrontmatter(source) {
  const { fm } = splitFrontmatter(source);
  const out = {};
  if (!fm) return out;
  for (const line of fm.split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.trimStart().startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (!["title", "description", "date", "slug", "draft", "unlisted"].includes(key)) continue;
    out[key] = unquoteScalar(line.slice(colon + 1));
  }
  return out;
}

function setFrontmatterFlags(source, { draft, unlisted }) {
  const { fm, body, eol } = splitFrontmatter(source);
  const lines = fm ? fm.split(/\r?\n/) : [];
  const nextLines = [];
  let sawDraft = false;
  let sawUnlisted = false;

  for (const line of lines) {
    if (/^draft\s*:/i.test(line)) {
      if (draft !== undefined) {
        nextLines.push(`draft: ${draft ? "true" : "false"}`);
        sawDraft = true;
      }
      continue;
    }
    if (/^unlisted\s*:/i.test(line)) {
      if (unlisted === true) {
        nextLines.push("unlisted: true");
        sawUnlisted = true;
      }
      continue;
    }
    nextLines.push(line);
  }
  if (draft !== undefined && !sawDraft) {
    nextLines.push(`draft: ${draft ? "true" : "false"}`);
  }
  if (unlisted === true && !sawUnlisted) {
    nextLines.push("unlisted: true");
  }
  return `---${eol}${nextLines.join(eol)}${eol}---${eol}${body}`;
}

function yamlString(text) {
  return JSON.stringify(String(text ?? "").trim());
}

function draftSlugFrom(fm, filename) {
  if (fm.slug && SLUG_RE.test(fm.slug.toLowerCase())) return fm.slug.toLowerCase();
  if (fm.title) return toSlug(fm.title, filename.replace(/\.md$/i, "").toLowerCase());
  return toSlug(filename.replace(/\.md$/i, ""), "draft");
}

function sortNewest(a, b) {
  return String(b.date || "").localeCompare(String(a.date || "")) ||
    a.filename.localeCompare(b.filename);
}

async function createAndOpenPr({ db, env, origin, actor, manifest, changes, note, fetchImpl }) {
  const loadFile = (p) => loadSourceText(env, origin, manifest, p);
  const { patchText } = await applyChanges(changes, loadFile, manifest);
  const now = Date.now();
  const inserted = await db
    .prepare(
      `INSERT INTO fabric_pull_requests
       (code, scope, base_version, note, changes_json, patch_text, status, screen, created_at, updated_at)
       VALUES (?, '/', ?, ?, ?, ?, 'open', 'safe', ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      manifest.version,
      note,
      JSON.stringify(changes),
      patchText,
      now,
      now,
    )
    .run();
  const id = inserted?.meta?.last_row_id;
  const opened = await mutateFabricPr({
    db,
    env,
    origin,
    actor,
    id,
    action: "github_pr",
    fetchImpl,
  });
  return {
    id,
    githubPrUrl: opened.ok ? opened.githubPrUrl : null,
    error: opened.ok ? null : opened.error,
  };
}

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);

  const origin = new URL(request.url).origin;
  const manifest = await loadManifest(env, origin);
  if (!manifest) return json({ error: "Fabric manifest unavailable" }, 503);

  const filePaths = Object.keys(manifest.files || {});
  const draftPaths = filePaths
    .filter((p) => UNLISTED_DRAFT_RE.test(p) && !p.endsWith("/_index.md"))
    .sort();
  const postPaths = filePaths
    .filter((p) => POST_DRAFT_RE.test(p) && !p.endsWith("/_index.md"))
    .sort();

  const unlisted = [];
  for (const repoPath of draftPaths) {
    const source = await loadSourceText(env, origin, manifest, repoPath);
    if (source === null) continue;
    const fm = parseFrontmatter(source);
    const filename = repoPath.split("/").at(-1);
    const slug = draftSlugFrom(fm, filename);
    const pathUrl = `/drafts/${slug}/`;
    let built = false;
    if (env?.ASSETS?.fetch) {
      try {
        const res = await env.ASSETS.fetch(new Request(new URL(`${pathUrl}index.md`, origin)));
        built = Boolean(res?.ok);
      } catch {
        built = false;
      }
    }
    unlisted.push({
      path: repoPath,
      filename,
      slug,
      title: fm.title || filename.replace(/\.md$/i, ""),
      description: fm.description || "",
      date: String(fm.date || "").slice(0, 10),
      built,
      pathUrl,
      url: `${origin}${pathUrl}`,
      markdownUrl: `${pathUrl}index.md`,
      suggestUrl: `${pathUrl}api/suggest`,
    });
  }

  const repoDrafts = [];
  for (const repoPath of postPaths) {
    const source = await loadSourceText(env, origin, manifest, repoPath);
    if (source === null) continue;
    const fm = parseFrontmatter(source);
    if (String(fm.draft || "").toLowerCase() !== "true") continue;
    const filename = repoPath.split("/").at(-1);
    repoDrafts.push({
      path: repoPath,
      filename,
      slug: draftSlugFrom(fm, filename),
      title: fm.title || filename.replace(/\.md$/i, ""),
      description: fm.description || "",
      date: String(fm.date || "").slice(0, 10),
    });
  }

  unlisted.sort(sortNewest);
  repoDrafts.sort(sortNewest);

  return json({ moderator: who.email, unlisted, repoDrafts });
}

export async function handleDraftsPost({ request, env, fetchImpl = fetch }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  const bytes = await readBoundedBytes(request, MAX_BODY_BYTES);
  if (!bytes) return json({ error: "Request body exceeds the 256 KiB limit" }, 413);

  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const origin = new URL(request.url).origin;
  const manifest = await loadManifest(env, origin);
  if (!manifest) return json({ error: "Fabric manifest unavailable" }, 503);

  const action = String(input?.action || "").trim().toLowerCase();

  if (action === "create") {
    const title = String(input?.title ?? "").trim();
    if (!title) return json({ error: "Title is required" }, 400);
    const rawSlug = String(input?.slug ?? "").trim();
    const slug = rawSlug ? toSlug(rawSlug, "") : toSlug(title, "");
    if (!SLUG_RE.test(slug)) return json({ error: "Invalid slug" }, 400);
    const targetPath = `content/drafts/${slug}.md`;
    if (Object.hasOwn(manifest.files || {}, targetPath)) {
      return json({ error: `Draft already exists at ${targetPath}` }, 409);
    }
    const description = String(input?.description ?? "").trim();
    const body = String(input?.body ?? "").trim();
    const nowIso = new Date().toISOString();
    const content = [
      "---",
      `title: ${yamlString(title.toLowerCase())}`,
      `slug: ${yamlString(slug)}`,
      `description: ${yamlString(description)}`,
      `date: ${nowIso}`,
      "draft: false",
      "unlisted: true",
      'authors: ["paulkinlan"]',
      "---",
      "",
      body || "Draft notes go here.",
      "",
    ].join("\n");

    const pr = await createAndOpenPr({
      db,
      env,
      origin,
      actor: who.email,
      manifest,
      changes: [{ path: targetPath, old: null, new: content }],
      note: `Create unlisted draft /drafts/${slug}/\n\nCreated from /admin/drafts/.`,
      fetchImpl,
    });
    return json(
      {
        ok: true,
        action: "create",
        targetPath,
        shareUrl: `${origin}/drafts/${slug}/`,
        ...pr,
      },
      201,
    );
  }

  if (action === "stage") {
    const srcPath = String(input?.path ?? "").trim();
    if (!POST_DRAFT_RE.test(srcPath) || srcPath.endsWith("/_index.md")) {
      return json({ error: "Invalid post draft path" }, 400);
    }
    const source = await loadSourceText(env, origin, manifest, srcPath);
    if (source === null) return json({ error: "Draft file not found" }, 404);
    const filename = srcPath.split("/").at(-1);
    const targetPath = `content/drafts/${filename}`;
    if (Object.hasOwn(manifest.files || {}, targetPath)) {
      return json({ error: `Destination already exists at ${targetPath}` }, 409);
    }
    const fm = parseFrontmatter(source);
    const slug = draftSlugFrom(fm, filename);
    const updated = setFrontmatterFlags(source, { draft: false, unlisted: true });
    const pr = await createAndOpenPr({
      db,
      env,
      origin,
      actor: who.email,
      manifest,
      changes: [
        { path: srcPath, old: null, new: null },
        { path: targetPath, old: null, new: updated },
      ],
      note: `Stage ${srcPath} as unlisted draft /drafts/${slug}/\n\nMoved from /admin/drafts/.`,
      fetchImpl,
    });
    return json(
      {
        ok: true,
        action: "stage",
        targetPath,
        shareUrl: `${origin}/drafts/${slug}/`,
        ...pr,
      },
      201,
    );
  }

  if (action === "publish") {
    const srcPath = String(input?.path ?? "").trim();
    if (!UNLISTED_DRAFT_RE.test(srcPath) || srcPath.endsWith("/_index.md")) {
      return json({ error: "Invalid unlisted draft path" }, 400);
    }
    const source = await loadSourceText(env, origin, manifest, srcPath);
    if (source === null) return json({ error: "Unlisted draft not found" }, 404);
    const filename = srcPath.split("/").at(-1);
    const targetPath = `content/posts/${filename}`;
    if (Object.hasOwn(manifest.files || {}, targetPath)) {
      return json({ error: `Post already exists at ${targetPath}` }, 409);
    }
    const updated = setFrontmatterFlags(source, { draft: false, unlisted: false });
    const pr = await createAndOpenPr({
      db,
      env,
      origin,
      actor: who.email,
      manifest,
      changes: [
        { path: srcPath, old: null, new: null },
        { path: targetPath, old: null, new: updated },
      ],
      note: `Publish unlisted draft ${srcPath} to ${targetPath}\n\nGraduated from /admin/drafts/.`,
      fetchImpl,
    });
    return json(
      {
        ok: true,
        action: "publish",
        targetPath,
        ...pr,
      },
      201,
    );
  }

  return json({ error: "Unsupported action (create, stage, publish)" }, 400);
}

export async function onRequestPost({ request, env }) {
  return handleDraftsPost({ request, env });
}
