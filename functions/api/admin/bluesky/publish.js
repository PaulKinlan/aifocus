import { adminActionStmt, verifyAccess } from "../../../_lib/access.js";
import { MAX_THUMB_BYTES, publishCustomPost, publishEssay } from "../../../_lib/bluesky.js";
import { isSameOrigin, json } from "../../../_lib/reader.js";

async function readUploadFile(file, label) {
  if (!file || typeof file.arrayBuffer !== "function") return null;
  if (Number(file.size || 0) >= MAX_THUMB_BYTES) {
    const err = new Error(`${label} exceeds ${MAX_THUMB_BYTES} bytes`);
    err.status = 400;
    throw err;
  }
  return {
    mimeType: String(file.type || "").split(";")[0].trim().toLowerCase(),
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}

function parseJsonArrayField(raw, label) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) throw new Error(`${label} must be a JSON array`);
    return parsed;
  } catch (err) {
    const e = new Error(err?.message || `Invalid ${label}`);
    e.status = 400;
    throw e;
  }
}

export async function onRequestPost({ request, env, waitUntil }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const origin = new URL(request.url).origin;
  const contentType = (request.headers.get("content-type") || "").toLowerCase();

  let result;
  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const text = String(form.get("text") ?? "");
      const threadPosts = parseJsonArrayField(form.get("threadPosts"), "threadPosts");
      const embedType = String(form.get("embedType") || "none");
      const quote = String(form.get("quote") || "").trim();
      const threadgate = String(form.get("threadgate") || "everyone").trim();
      const disableQuotes = String(form.get("disableQuotes") || "") === "true";
      const dryRun = String(form.get("dryRun") || "") === "true";

      let embed = { type: embedType };
      if (embedType === "external") {
        const thumbFile = form.get("thumb");
        const thumb = thumbFile && typeof thumbFile === "object" && thumbFile.size > 0
          ? await readUploadFile(thumbFile, "Thumbnail")
          : null;
        embed = {
          type: "external",
          uri: String(form.get("linkUrl") || "").trim(),
          title: String(form.get("title") || "").trim(),
          description: String(form.get("description") || "").trim(),
          essayPath: String(form.get("essayPath") || "").trim(),
          ...(thumb ? { thumb } : {}),
        };
      } else if (embedType === "images") {
        const rawFiles = form.getAll("images");
        const alts = form.getAll("alts").map((a) => String(a ?? ""));
        const widths = form.getAll("widths").map((w) => Number(w) || null);
        const heights = form.getAll("heights").map((h) => Number(h) || null);
        const images = [];
        for (let i = 0; i < rawFiles.length; i += 1) {
          const uploaded = await readUploadFile(rawFiles[i], `Image ${i + 1}`);
          if (!uploaded) continue;
          images.push({
            ...uploaded,
            alt: alts[i] || "",
            ...(widths[i] && heights[i] ? { width: widths[i], height: heights[i] } : {}),
          });
        }
        embed = { type: "images", images };
      }

      result = await publishCustomPost(env, {
        origin,
        text,
        ...(threadPosts ? { posts: threadPosts } : {}),
        embed,
        quote,
        threadgate,
        disableQuotes,
        dryRun,
      });
    } else {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return json({ ok: false, error: "Invalid JSON body" }, 400);
      }
      const mode = String(body.mode || (body.href ? "essay" : "custom"));
      const quote = typeof body.quote === "string" ? body.quote.trim() : "";
      const threadgate = typeof body.threadgate === "string" ? body.threadgate.trim() : "everyone";
      const disableQuotes = body.disableQuotes === true;

      if (mode === "essay" || mode === "lab") {
        const publishing = publishEssay(env, {
          origin,
          keepOldDate: true,
          href: typeof body.href === "string" ? body.href : "",
          text: typeof body.text === "string" ? body.text : undefined,
          posts: Array.isArray(body.posts) ? body.posts : undefined,
          extraPosts: Array.isArray(body.extraPosts) ? body.extraPosts : [],
          includeCard: body.includeCard !== false,
          quote,
          threadgate,
          disableQuotes,
          force: body.force === true,
          dryRun: Boolean(body.dryRun),
        });
        // Finish even if the browser goes away (a phone locking its screen).
        if (typeof waitUntil === "function") waitUntil(publishing.catch(() => {}));
        result = await publishing;
      } else {
        const embedType = body.embed?.type || (body.linkUrl ? "external" : "none");
        const embed =
          embedType === "external"
            ? {
                type: "external",
                uri: body.embed?.uri || body.linkUrl || "",
                title: body.embed?.title || body.title || "",
                description: body.embed?.description || body.description || "",
                essayPath: body.embed?.essayPath || body.essayPath || "",
              }
            : { type: embedType };
        result = await publishCustomPost(env, {
          origin,
          text: typeof body.text === "string" ? body.text : "",
          posts: Array.isArray(body.posts) ? body.posts : undefined,
          embed,
          quote,
          threadgate,
          disableQuotes,
          dryRun: Boolean(body.dryRun),
        });
      }
    }
  } catch (err) {
    return json({ ok: false, error: err?.message || "Bluesky publish failed" }, err?.status || 500);
  }

  if (result.ok && !result.dryRun && result.entry) {
    const auditAction =
      result.entry.kind === "custom"
        ? "bluesky_publish_custom"
        : result.entry.kind === "lab"
          ? "bluesky_publish_lab"
          : "bluesky_publish_essay";
    await db
      .batch([
        adminActionStmt(db, {
          actor: who.email,
          action: auditAction,
          subject: result.entry.href,
          before: null,
          after: { atUri: result.entry.atUri, webUrl: result.entry.webUrl, threadUris: result.entry.threadUris },
          now: Date.now(),
        }),
      ])
      .catch(() => {});
  }

  const status = typeof result.status === "number" ? result.status : result.ok ? 200 : 502;
  return json(result, status);
}
