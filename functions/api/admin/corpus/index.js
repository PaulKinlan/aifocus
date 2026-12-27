// GET    /api/admin/corpus            list stored objects in CORPUS_BUCKET
// POST   /api/admin/corpus            upload file (multipart) or markdown note (JSON)
// DELETE /api/admin/corpus  { key }   delete one object from CORPUS_BUCKET
//
// Protected by Cloudflare Access (verifyAccess) + same-origin check on writes.

import { verifyAccess, adminActionStmt } from "../../../_lib/access.js";
import {
  ALLOWED_CORPUS_SOURCES,
  isValidCorpusKey,
  sanitizeCorpusKey,
  toSlug,
} from "../../../_lib/fabric/corpus-parsers.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

const MAX_MULTIPART_BYTES = 5 * 1024 * 1024;
const MAX_JSON_CONTENT_BYTES = 1024 * 1024;
const MAX_LIST_OBJECTS = 2000;

function contentTypeForKey(key) {
  const lower = String(key).toLowerCase();
  if (lower.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".csv")) return "text/csv; charset=utf-8";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

async function auditCorpusAction(db, { actor, action, subject, after = null }) {
  if (!db) return;
  try {
    await adminActionStmt(db, {
      actor,
      action,
      subject,
      before: null,
      after,
      now: Date.now(),
    }).run();
  } catch (err) {
    console.warn("corpus audit log failed:", err?.message ?? err);
  }
}

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);

  const bucket = env?.CORPUS_BUCKET;
  const countsBySource = Object.fromEntries(
    ALLOWED_CORPUS_SOURCES.map((s) => [s, 0]),
  );
  if (!bucket || typeof bucket.list !== "function") {
    return json({
      moderator: who.email,
      bucketBound: false,
      instance: env?.CORPUS_AI_SEARCH_INSTANCE || null,
      countsBySource,
      total: 0,
      objects: [],
    });
  }

  const url = new URL(request.url);
  const filterSource = url.searchParams.get("source") || "";
  const validFilter = ALLOWED_CORPUS_SOURCES.includes(filterSource)
    ? filterSource
    : "";

  const allObjects = [];
  let cursor;
  while (allObjects.length < MAX_LIST_OBJECTS) {
    const listed = await bucket.list({
      cursor,
      limit: Math.min(500, MAX_LIST_OBJECTS - allObjects.length),
    });
    for (const o of listed?.objects || []) {
      const key = String(o?.key || "");
      if (!key) continue;
      const slash = key.indexOf("/");
      const source = slash > 0 ? key.slice(0, slash) : "docs";
      if (Object.hasOwn(countsBySource, source)) countsBySource[source] += 1;
      allObjects.push({
        key,
        source,
        size: Number(o?.size) || 0,
        uploaded: o?.uploaded ? new Date(o.uploaded).toISOString() : null,
      });
    }
    if (!listed?.truncated || !listed?.cursor) break;
    cursor = listed.cursor;
  }

  allObjects.sort((a, b) =>
    String(b.uploaded || "").localeCompare(String(a.uploaded || "")) ||
    a.key.localeCompare(b.key),
  );

  const filtered = validFilter
    ? allObjects.filter((o) => o.source === validFilter)
    : allObjects;

  return json({
    moderator: who.email,
    bucketBound: true,
    instance: env?.CORPUS_AI_SEARCH_INSTANCE || null,
    countsBySource,
    total: allObjects.length,
    objects: filtered,
  });
}

export async function onRequestPost({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  const bucket = env?.CORPUS_BUCKET;
  if (!bucket || typeof bucket.put !== "function") {
    return json({ error: "CORPUS_BUCKET R2 binding is not configured" }, 503);
  }

  const contentType = request.headers.get("Content-Type") || "";
  const nowIso = new Date().toISOString();

  if (contentType.includes("multipart/form-data")) {
    let form;
    try {
      form = await request.formData();
    } catch {
      return json({ error: "Invalid multipart form data" }, 400);
    }
    const file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      return json({ error: "Missing file upload" }, 400);
    }
    if (file.size > MAX_MULTIPART_BYTES) {
      return json({ error: "File exceeds the 5 MiB limit" }, 413);
    }
    const source = String(form.get("source") || "docs").trim().toLowerCase();
    const rawName = String(form.get("filename") || file.name || "").trim();
    const key = sanitizeCorpusKey(source, rawName);
    if (!key) {
      return json(
        { error: "Invalid filename, source, or disallowed extension (.md, .txt, .pdf, .json, .csv)" },
        400,
      );
    }
    const buf = await file.arrayBuffer();
    if (buf.byteLength === 0) return json({ error: "File is empty" }, 400);
    if (buf.byteLength > MAX_MULTIPART_BYTES) {
      return json({ error: "File exceeds the 5 MiB limit" }, 413);
    }

    await bucket.put(key, buf, {
      httpMetadata: { contentType: contentTypeForKey(key) },
      customMetadata: { source, uploadedBy: who.email, uploadedAt: nowIso },
    });
    await auditCorpusAction(env?.READER_DB, {
      actor: who.email,
      action: "corpus_upload",
      subject: key,
      after: { size: buf.byteLength, source },
    });
    return json({ ok: true, key, size: buf.byteLength, source }, 201);
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const source = String(input?.source || "docs").trim().toLowerCase();
  const title = typeof input?.title === "string" ? input.title.trim() : "";
  const rawFilename =
    typeof input?.filename === "string" && input.filename.trim()
      ? input.filename.trim()
      : `${toSlug(title, "note")}.md`;
  const key = sanitizeCorpusKey(source, rawFilename);
  if (!key) {
    return json(
      { error: "Invalid filename, source, or disallowed extension (.md, .txt, .pdf, .json, .csv)" },
      400,
    );
  }
  const rawContent = typeof input?.content === "string" ? input.content.trim() : "";
  if (!rawContent) return json({ error: "Content is required" }, 400);

  const finalBody =
    title && key.endsWith(".md") && !rawContent.startsWith("# ")
      ? `# ${title}\n\n${rawContent}\n`
      : `${rawContent}\n`;
  const bytes = new TextEncoder().encode(finalBody);
  if (bytes.byteLength > MAX_JSON_CONTENT_BYTES) {
    return json({ error: "Content exceeds the 1 MiB limit" }, 413);
  }

  await bucket.put(key, bytes, {
    httpMetadata: { contentType: contentTypeForKey(key) },
    customMetadata: { source, uploadedBy: who.email, uploadedAt: nowIso },
  });
  await auditCorpusAction(env?.READER_DB, {
    actor: who.email,
    action: "corpus_upload",
    subject: key,
    after: { size: bytes.byteLength, source },
  });
  return json({ ok: true, key, size: bytes.byteLength, source }, 201);
}

export async function onRequestDelete({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);

  const bucket = env?.CORPUS_BUCKET;
  if (!bucket || typeof bucket.delete !== "function") {
    return json({ error: "CORPUS_BUCKET R2 binding is not configured" }, 503);
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const key = typeof input?.key === "string" ? input.key.trim() : "";
  if (!isValidCorpusKey(key)) return json({ error: "Invalid corpus key" }, 400);

  await bucket.delete(key);
  await auditCorpusAction(env?.READER_DB, {
    actor: who.email,
    action: "corpus_delete",
    subject: key,
  });
  return json({ ok: true, deleted: key });
}
