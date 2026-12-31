// GET  /api/admin/drafts        list draft: true / unlisted posts in content/posts/
// POST /api/admin/drafts        create a draft: true post or publish one in place (draft: false) via PR
//
// Protected by Cloudflare Access (verifyAccess) + same-origin check on writes.
// `hugo -D` builds draft: true posts in place at /<slug>/ (noindex, no-store,
// unlisted from sitemap/RSS/indexes/grounding); Publish flips draft: false in place.

import { verifyAccess } from "../../_lib/access.js";
import { loadDraftPaths } from "../../_lib/drafts.js";
import { mutateFabricPr } from "../../_lib/fabric/admin.js";
import { applyChanges, loadManifest, loadSourceText } from "../../_lib/fabric/source.js";
import { readBoundedBytes } from "../../_lib/read-bounded.js";
import { isSameOrigin, json } from "../../_lib/reader.js";

const MAX_BODY_BYTES = 256 * 1024;
const POST_DRAFT_RE = /^content\/posts\/[a-zA-Z0-9._-]+\.md$/;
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

function setFrontmatterPublished(source) {
  const { fm, body, eol } = splitFrontmatter(source);
  const lines = fm ? fm.split(/\r?\n/) : [];
  const nextLines = [];
  let sawDraft = false;

  for (const line of lines) {
    if (/^draft\s*:/i.test(line)) {
      nextLines.push("draft: false");
      sawDraft = true;
      continue;
    }
    if (/^unlisted\s*:/i.test(line)) {
      continue;
    }
    nextLines.push(line);
  }
  if (!sawDraft) {
    nextLines.push("draft: false");
  }
  return `---${eol}${nextLines.join(eol)}${eol}---${eol}${body}`;
}

function buildPublishChange(targetPath, source) {
  const updated = setFrontmatterPublished(source);
  if (updated === source) return null;

  // Prefer a single-line targeted edit when only flipping `draft: true` -> `draft: false`.
  const { fm } = splitFrontmatter(source);
  const hasUnlisted = /^unlisted\s*:/im.test(fm);
  const draftLineMatch = /^(draft\s*:\s*true[ \t]*)$/im.exec(fm);
  if (!hasUnlisted && draftLineMatch && source.split(draftLineMatch[1]).length === 2) {
    return { path: targetPath, old: draftLineMatch[1], new: "draft: false" };
  }
  return { path: targetPath, old: null, new: updated };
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
  const action = env?.ARTIFACTS ? "merge_git" : "github_pr";
  const opened = await mutateFabricPr({
    db,
    env,
    origin,
    actor,
    id,
    action,
    fetchImpl,
  });
  return {
    id,
    commit: opened.ok ? opened.commit || null : null,
    shortCommit: opened.ok ? opened.shortCommit || null : null,
    branch: opened.ok ? opened.branch || null : null,
    githubPrUrl: opened.ok ? opened.githubPrUrl || null : null,
    error: opened.ok ? null : opened.error,
  };
}

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);

  const origin = new URL(request.url).origin;
  const manifest = await loadManifest(env, origin);
  if (!manifest) return json({ error: "Fabric manifest unavailable" }, 503);

  const builtDrafts = await loadDraftPaths(env, origin);
  const postPaths = Object.keys(manifest.files || {})
    .filter((p) => POST_DRAFT_RE.test(p) && !p.endsWith("/_index.md"))
    .sort();

  const drafts = [];
  for (const repoPath of postPaths) {
    const source = await loadSourceText(env, origin, manifest, repoPath);
    if (source === null) continue;
    const fm = parseFrontmatter(source);
    const isDraft = String(fm.draft || "").toLowerCase() === "true";
    const isUnlisted = String(fm.unlisted || "").toLowerCase() === "true";
    if (!isDraft && !isUnlisted) continue;

    const filename = repoPath.split("/").at(-1);
    const slug = draftSlugFrom(fm, filename);
    const pathUrl = `/${slug}/`;
    let built = builtDrafts.has(pathUrl.toLowerCase());
    if (!built && env?.ASSETS?.fetch) {
      try {
        const res = await env.ASSETS.fetch(new Request(new URL(`${pathUrl}index.md`, origin)));
        built = Boolean(res?.ok);
      } catch {
        built = false;
      }
    }
    drafts.push({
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

  drafts.sort(sortNewest);

  return json({ moderator: who.email, drafts });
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
    const targetPath = `content/posts/${slug}.md`;
    if (Object.hasOwn(manifest.files || {}, targetPath)) {
      return json({ error: `Post already exists at ${targetPath}` }, 409);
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
      "draft: true",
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
      note: `Create unlisted draft /${slug}/\n\nCreated from /admin/drafts/.`,
      fetchImpl,
    });
    return json(
      {
        ok: true,
        action: "create",
        targetPath,
        shareUrl: `${origin}/${slug}/`,
        ...pr,
      },
      201,
    );
  }

  if (action === "publish") {
    const srcPath = String(input?.path ?? "").trim();
    if (!POST_DRAFT_RE.test(srcPath) || srcPath.endsWith("/_index.md")) {
      return json({ error: "Invalid draft path" }, 400);
    }
    const source = await loadSourceText(env, origin, manifest, srcPath);
    if (source === null) return json({ error: "Draft not found" }, 404);
    const change = buildPublishChange(srcPath, source);
    if (!change) return json({ error: "File is already published" }, 400);
    const filename = srcPath.split("/").at(-1);
    const fm = parseFrontmatter(source);
    const slug = draftSlugFrom(fm, filename);
    const pr = await createAndOpenPr({
      db,
      env,
      origin,
      actor: who.email,
      manifest,
      changes: [change],
      note: `Publish draft ${srcPath} (draft: false)\n\nPublished from /admin/drafts/.`,
      fetchImpl,
    });
    return json(
      {
        ok: true,
        action: "publish",
        targetPath: srcPath,
        shareUrl: `${origin}/${slug}/`,
        ...pr,
      },
      201,
    );
  }

  return json({ error: "Unsupported action (create, publish)" }, 400);
}

export async function onRequestPost({ request, env }) {
  return handleDraftsPost({ request, env });
}
