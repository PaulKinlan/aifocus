// GET  /api/admin/drafts              list draft: true / unlisted posts in content/posts/
// GET  /api/admin/drafts?path=...     load full frontmatter + Markdown body of one post
// POST /api/admin/drafts              create, save, or publish in place (draft: false)
//
// Protected by Cloudflare Access (verifyAccess) + same-origin check on writes.
// When env.ARTIFACTS is bound, reads prefer live HEAD on `main` (so newly saved
// drafts appear immediately before Workers Builds finishes) and writes commit
// directly to `main` via `merge_git`.

import { verifyAccess } from "../../_lib/access.js";
import { loadDraftPaths } from "../../_lib/drafts.js";
import { mutateFabricPr } from "../../_lib/fabric/admin.js";
import { applyChanges, loadManifest, loadSourceText } from "../../_lib/fabric/source.js";
import { readBoundedBytes } from "../../_lib/read-bounded.js";
import { isSameOrigin, json } from "../../_lib/reader.js";
import { disposeRpcStub } from "../../_lib/rpc-dispose.js";

const MAX_BODY_BYTES = 512 * 1024;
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

function yamlString(text) {
  return JSON.stringify(String(text ?? "").trim());
}

function updateFrontmatterAndBody(source, updates = {}, newBody = undefined) {
  const { fm, body: existingBody, eol } = splitFrontmatter(source);
  const lines = fm ? fm.split(/\r?\n/) : [];
  const nextLines = [];
  const seen = new Set();

  for (const line of lines) {
    if (/^\s/.test(line) || line.trimStart().startsWith("#")) {
      nextLines.push(line);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) {
      nextLines.push(line);
      continue;
    }
    const key = line.slice(0, colon).trim();
    const lower = key.toLowerCase();

    if (lower === "unlisted" && updates.publish === true) {
      continue;
    }
    if (lower === "draft" && updates.publish === true) {
      nextLines.push("draft: false");
      seen.add("draft");
      continue;
    }
    if (lower === "title" && updates.title !== undefined) {
      nextLines.push(`title: ${yamlString(updates.title)}`);
      seen.add("title");
      continue;
    }
    if (lower === "slug" && updates.slug !== undefined) {
      nextLines.push(`slug: ${yamlString(updates.slug)}`);
      seen.add("slug");
      continue;
    }
    if (lower === "description" && updates.description !== undefined) {
      nextLines.push(`description: ${yamlString(updates.description)}`);
      seen.add("description");
      continue;
    }
    if (lower === "date" && updates.date !== undefined) {
      nextLines.push(`date: ${String(updates.date).trim()}`);
      seen.add("date");
      continue;
    }
    nextLines.push(line);
  }

  if (updates.title !== undefined && !seen.has("title")) {
    nextLines.push(`title: ${yamlString(updates.title)}`);
  }
  if (updates.slug !== undefined && !seen.has("slug")) {
    nextLines.push(`slug: ${yamlString(updates.slug)}`);
  }
  if (updates.description !== undefined && !seen.has("description")) {
    nextLines.push(`description: ${yamlString(updates.description)}`);
  }
  if (updates.date !== undefined && !seen.has("date")) {
    nextLines.push(`date: ${String(updates.date).trim()}`);
  }
  if (updates.publish === true && !seen.has("draft")) {
    nextLines.push("draft: false");
  }

  let bodyOut = existingBody;
  if (typeof newBody === "string") {
    const normalizedBody = newBody.replace(/\r\n?/g, "\n").replace(/^\n+/, "");
    const finalBody = normalizedBody
      ? normalizedBody.endsWith("\n")
        ? normalizedBody
        : `${normalizedBody}\n`
      : "";
    bodyOut = eol === "\r\n" ? finalBody.replace(/\n/g, "\r\n") : finalBody;
    bodyOut = `${eol}${bodyOut}`;
  }

  return `---${eol}${nextLines.join(eol)}${eol}---${eol}${bodyOut}`;
}

function setFrontmatterPublished(source) {
  return updateFrontmatterAndBody(source, { publish: true });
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

function draftSlugFrom(fm, filename) {
  if (fm.slug && SLUG_RE.test(fm.slug.toLowerCase())) return fm.slug.toLowerCase();
  if (fm.title) return toSlug(fm.title, filename.replace(/\.md$/i, "").toLowerCase());
  return toSlug(filename.replace(/\.md$/i, ""), "draft");
}

function sortNewest(a, b) {
  return String(b.date || "").localeCompare(String(a.date || "")) ||
    a.filename.localeCompare(b.filename);
}

async function openArtifactsRepo(env, repoName = "aifocus") {
  if (!env?.ARTIFACTS || typeof env.ARTIFACTS.get !== "function") return null;
  let repo = null;
  let owned = false;
  try {
    repo = await env.ARTIFACTS.get(repoName);
    const log = await repo.log({ ref: "main", limit: 1 });
    const headSha = log?.[0]?.hash;
    if (!headSha || !/^[0-9a-f]{40}$/.test(headSha)) return null;
    owned = true;
    return { repo, headSha };
  } catch {
    return null;
  } finally {
    // A failed open (log throws, or no valid HEAD) must still release the
    // stub this call minted; a successful open transfers ownership to the
    // withArtifactsRepo caller, which disposes it (gh#189).
    if (!owned) disposeRpcStub(repo);
  }
}

// env.ARTIFACTS.get() returns an RPC stub. Dropping it without releasing it
// makes the runtime log "An RPC stub was not disposed properly" (gh#189), so
// run `fn` with the { repo, headSha } handle (or null) and dispose the stub
// afterwards, on every exit path.
async function withArtifactsRepo(env, fn) {
  const art = await openArtifactsRepo(env);
  try {
    return await fn(art);
  } finally {
    disposeRpcStub(art?.repo);
  }
}

async function readLivePostSource(env, origin, manifest, repoPath, art = null) {
  const live = art ?? (await openArtifactsRepo(env));
  // A handle this call opened itself must not outlive the call (gh#189);
  // shared handles are disposed by the withArtifactsRepo caller.
  const ownLive = live !== null && live !== art;
  if (live) {
    try {
      const blob = await live.repo.readFile({ ref: live.headSha, path: repoPath });
      if (blob) return await blob.text();
    } catch {
      // Fall through to static manifest snapshot.
    } finally {
      if (ownLive) {
        disposeRpcStub(live.repo);
      }
    }
  }
  return manifest ? loadSourceText(env, origin, manifest, repoPath) : null;
}

async function listPostPaths(env, manifest, art) {
  const paths = new Set(
    Object.keys(manifest?.files || {}).filter((p) => POST_DRAFT_RE.test(p) && !p.endsWith("/_index.md")),
  );
  if (art) {
    try {
      const listing = await art.repo.readTree({ ref: art.headSha, path: "content/posts" });
      const entries = Array.isArray(listing) ? listing : listing?.entries || [];
      for (const entry of entries) {
        if (entry?.type !== "blob" || !entry?.name) continue;
        const p = `content/posts/${entry.name}`;
        if (POST_DRAFT_RE.test(p) && !p.endsWith("/_index.md")) paths.add(p);
      }
    } catch {
      // Ignore live tree listing failures and fall back to manifest paths.
    }
  }
  return [...paths].sort();
}

async function checkDraftBuilt(env, origin, builtDrafts, pathUrl) {
  if (builtDrafts.has(pathUrl.toLowerCase())) return true;
  if (!env?.ASSETS?.fetch) return false;
  try {
    const res = await env.ASSETS.fetch(new Request(new URL(`${pathUrl}index.md`, origin)));
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

async function createAndOpenPr({ db, env, origin, actor, manifest, changes, note, fetchImpl }) {
  // The Artifacts handle this function opens itself is disposed before it
  // returns (gh#189); see withArtifactsRepo for why.
  const art = await openArtifactsRepo(env);
  try {
    return await createAndOpenPrWithArt({ db, env, origin, actor, manifest, changes, note, fetchImpl, art });
  } finally {
    disposeRpcStub(art?.repo);
  }
}

async function createAndOpenPrWithArt({ db, env, origin, actor, manifest, changes, note, fetchImpl, art }) {
  const liveFiles = { ...(manifest?.files || {}) };
  const loadFile = async (p) => {
    const text = await readLivePostSource(env, origin, manifest, p, art);
    return text;
  };
  for (const ch of changes) {
    if (ch.path && art) {
      const existing = await readLivePostSource(env, origin, manifest, ch.path, art);
      if (existing !== null) liveFiles[ch.path] = art.headSha;
    }
  }
  const { patchText } = await applyChanges(
    changes,
    loadFile,
    { ...(manifest || {}), files: liveFiles },
  );
  const now = Date.now();
  const inserted = await db
    .prepare(
      `INSERT INTO fabric_pull_requests
       (code, scope, base_version, note, changes_json, patch_text, status, screen, created_at, updated_at)
       VALUES (?, '/', ?, ?, ?, ?, 'open', 'safe', ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      art ? art.headSha.slice(0, 7) : manifest.version,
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

  const url = new URL(request.url);
  const origin = url.origin;
  const manifest = await loadManifest(env, origin);
  if (!manifest && !env?.ARTIFACTS) return json({ error: "Fabric manifest unavailable" }, 503);

  const builtDrafts = await loadDraftPaths(env, origin);
  return withArtifactsRepo(env, async (art) => {
    // Single-draft mode: GET /api/admin/drafts?path=content/posts/<file>.md
    const requestedPath = url.searchParams.get("path");
    if (requestedPath !== null) {
      const repoPath = String(requestedPath).trim();
      if (!POST_DRAFT_RE.test(repoPath) || repoPath.endsWith("/_index.md")) {
        return json({ error: "Invalid draft path" }, 400);
      }
      const source = await readLivePostSource(env, origin, manifest, repoPath, art);
      if (source === null) return json({ error: "Draft not found" }, 404);
      const fm = parseFrontmatter(source);
      const { body } = splitFrontmatter(source);
      const filename = repoPath.split("/").at(-1);
      const slug = draftSlugFrom(fm, filename);
      const pathUrl = `/${slug}/`;
      const built = await checkDraftBuilt(env, origin, builtDrafts, pathUrl);
      return json({
        path: repoPath,
        filename,
        slug,
        frontmatter: {
          title: fm.title || filename.replace(/\.md$/i, ""),
          slug,
          description: fm.description || "",
          date: fm.date || "",
          draft: String(fm.draft || "").toLowerCase() === "true",
          unlisted: String(fm.unlisted || "").toLowerCase() === "true",
        },
        body: body.replace(/^\r?\n/, ""),
        source,
        built,
        pathUrl,
        url: `${origin}${pathUrl}`,
        markdownUrl: `${pathUrl}index.md`,
        suggestUrl: `${pathUrl}api/suggest`,
        gitConfigured: Boolean(env?.ARTIFACTS),
      });
    }

    // List mode: return all draft: true / unlisted posts.
    const postPaths = await listPostPaths(env, manifest, art);
    const drafts = [];
    for (const repoPath of postPaths) {
      const source = await readLivePostSource(env, origin, manifest, repoPath, art);
      if (source === null) continue;
      const fm = parseFrontmatter(source);
      const isDraft = String(fm.draft || "").toLowerCase() === "true";
      const isUnlisted = String(fm.unlisted || "").toLowerCase() === "true";
      if (!isDraft && !isUnlisted) continue;

      const filename = repoPath.split("/").at(-1);
      const slug = draftSlugFrom(fm, filename);
      const pathUrl = `/${slug}/`;
      const built = await checkDraftBuilt(env, origin, builtDrafts, pathUrl);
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

    return json({
      moderator: who.email,
      gitConfigured: Boolean(env?.ARTIFACTS),
      drafts,
    });
  });
}

export async function handleDraftsPost({ request, env, fetchImpl = fetch }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader database is not configured" }, 503);

  const bytes = await readBoundedBytes(request, MAX_BODY_BYTES);
  if (!bytes) return json({ error: "Request body exceeds the 512 KiB limit" }, 413);

  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const origin = new URL(request.url).origin;
  const manifest = await loadManifest(env, origin);
  if (!manifest && !env?.ARTIFACTS) return json({ error: "Fabric manifest unavailable" }, 503);

  const action = String(input?.action || "").trim().toLowerCase();

  if (action === "create") {
    const title = String(input?.title ?? "").trim();
    if (!title) return json({ error: "Title is required" }, 400);
    const rawSlug = String(input?.slug ?? "").trim();
    const slug = rawSlug ? toSlug(rawSlug, "") : toSlug(title, "");
    if (!SLUG_RE.test(slug)) return json({ error: "Invalid slug" }, 400);
    const targetPath = `content/posts/${slug}.md`;
    return withArtifactsRepo(env, async (art) => {
      const existing = await readLivePostSource(env, origin, manifest, targetPath, art);
      if (existing !== null) {
        return json({ error: `Post already exists at ${targetPath}` }, 409);
      }
      const description = String(input?.description ?? "").trim();
      const rawDate = String(input?.date ?? "").trim();
      const dateVal = rawDate || new Date().toISOString();
      const rawBody = String(input?.body ?? "").replace(/\r\n?/g, "\n");
      const bodyText = rawBody.trim() ? (rawBody.endsWith("\n") ? rawBody : `${rawBody}\n`) : "Draft notes go here.\n";
      const content = [
        "---",
        `title: ${yamlString(title)}`,
        `slug: ${yamlString(slug)}`,
        `description: ${yamlString(description)}`,
        `date: ${dateVal}`,
        "draft: true",
        'authors: ["paulkinlan"]',
        "---",
        "",
        bodyText,
      ].join("\n");

      const pr = await createAndOpenPr({
        db,
        env,
        origin,
        actor: who.email,
        manifest: manifest || { version: "live", files: {} },
        changes: [{ path: targetPath, old: null, new: content }],
        note: `Create unlisted draft /${slug}/\n\nCreated from /admin/drafts/.`,
        fetchImpl,
      });
      return json(
        {
          ok: true,
          action: "create",
          targetPath,
          slug,
          shareUrl: `${origin}/${slug}/`,
          source: content,
          body: bodyText,
          ...pr,
        },
        201,
      );
    });
    }

  if (action === "save") {
    const targetPath = String(input?.path ?? "").trim();
    if (!POST_DRAFT_RE.test(targetPath) || targetPath.endsWith("/_index.md")) {
      return json({ error: "Invalid draft path" }, 400);
    }
    return withArtifactsRepo(env, async (art) => {
      const source = await readLivePostSource(env, origin, manifest, targetPath, art);
      if (source === null) return json({ error: "Draft not found" }, 404);

      const updates = {};
      if (input?.title !== undefined) {
        const nextTitle = String(input.title).trim();
        if (!nextTitle) return json({ error: "Title is required" }, 400);
        updates.title = nextTitle;
      }
      if (input?.description !== undefined) {
        updates.description = String(input.description).trim();
      }
      if (input?.date !== undefined) {
        const nextDate = String(input.date).trim();
        if (nextDate) updates.date = nextDate;
      }
      if (input?.slug !== undefined) {
        const nextSlug = toSlug(input.slug, "");
        if (!SLUG_RE.test(nextSlug)) return json({ error: "Invalid slug" }, 400);
        updates.slug = nextSlug;
      }
      const shouldPublish = input?.publish === true;
      if (shouldPublish) updates.publish = true;

      const newBody = typeof input?.body === "string" ? input.body : undefined;
      const updated = updateFrontmatterAndBody(source, updates, newBody);
      const filename = targetPath.split("/").at(-1);
      const fmAfter = parseFrontmatter(updated);
      const slug = draftSlugFrom(fmAfter, filename);
      const { body: savedBody } = splitFrontmatter(updated);

      if (updated === source) {
        return json({
          ok: true,
          action: "save",
          unchanged: true,
          targetPath,
          slug,
          shareUrl: `${origin}/${slug}/`,
          source,
          body: savedBody.replace(/^\r?\n/, ""),
        });
      }

      const said = String(input?.note ?? "").trim();
      const note = shouldPublish
        ? `Publish draft ${targetPath} (draft: false)${said ? `: ${said}` : ""}\n\nPublished from /admin/drafts/.`
        : `Edit draft ${targetPath}${said ? `: ${said}` : ""}\n\nSaved from /admin/drafts/.`;

      const pr = await createAndOpenPr({
        db,
        env,
        origin,
        actor: who.email,
        manifest: manifest || { version: "live", files: {} },
        changes: [{ path: targetPath, old: null, new: updated }],
        note,
        fetchImpl,
      });
      return json(
        {
          ok: true,
          action: "save",
          published: shouldPublish,
          targetPath,
          slug,
          shareUrl: `${origin}/${slug}/`,
          source: updated,
          body: savedBody.replace(/^\r?\n/, ""),
          ...pr,
        },
        201,
      );
    });
    }

  if (action === "publish") {
    const srcPath = String(input?.path ?? "").trim();
    if (!POST_DRAFT_RE.test(srcPath) || srcPath.endsWith("/_index.md")) {
      return json({ error: "Invalid draft path" }, 400);
    }
    return withArtifactsRepo(env, async (art) => {
      const source = await readLivePostSource(env, origin, manifest, srcPath, art);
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
        manifest: manifest || { version: "live", files: {} },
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
    });
    }

  return json({ error: "Unsupported action (create, save, publish)" }, 400);
}

export async function onRequestPost({ request, env }) {
  return handleDraftsPost({ request, env });
}
