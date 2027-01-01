import {
  PROFILE_ALLOWED_MIMES,
  PROFILE_MAX_IMAGE_BYTES,
  auditAdminAction,
  bestEffortPdsCrawl,
  pdsErrorResponse,
  profileBlobPath,
  releaseAdminStub,
  requireAdmin,
} from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needStub: true });
  if (!ctx.ok) return ctx.response;
  try {
    const slot = new URL(request.url).searchParams.get("slot") || "";
    if (slot !== "avatar" && slot !== "banner") {
      return json({ ok: false, error: "Query ?slot=avatar or ?slot=banner is required" }, 400);
    }

    const mime = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!PROFILE_ALLOWED_MIMES.includes(mime)) {
      return json({ ok: false, error: "Content-Type must be image/jpeg or image/png" }, 400);
    }

    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > PROFILE_MAX_IMAGE_BYTES) {
      return json({ ok: false, error: `BlobTooLarge: max ${PROFILE_MAX_IMAGE_BYTES} bytes` }, 400);
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length) {
      return json({ ok: false, error: "InvalidRecord: empty image body" }, 400);
    }
    if (bytes.length > PROFILE_MAX_IMAGE_BYTES) {
      return json({ ok: false, error: `BlobTooLarge: max ${PROFILE_MAX_IMAGE_BYTES} bytes` }, 400);
    }

    try {
      const res = await ctx.stub.updateProfile(ctx.siteOrigin, { [slot]: { mimeType: mime, bytes } });
      const crawl = await bestEffortPdsCrawl(ctx.stub, ctx.siteOrigin);
      await auditAdminAction(ctx.db, {
        actor: ctx.who.email,
        action: "pds_profile_image",
        subject: `${res.did}#${slot}`,
        before: null,
        after: {
          mimeType: mime,
          size: bytes.length,
          cid: res.profile?.[slot]?.ref?.$link || null,
        },
        now: Date.now(),
      });
      return json({
        ok: true,
        slot,
        ...res,
        blob: res.profile?.[slot] || null,
        avatarPath: profileBlobPath(res.did, res.profile?.avatar),
        bannerPath: profileBlobPath(res.did, res.profile?.banner),
        ...(crawl ? { crawl } : {}),
      });
    } catch (err) {
      return pdsErrorResponse(err);
    }
  } finally {
    releaseAdminStub(ctx);
  }
}
