import {
  DEFAULT_AVATAR_PATH,
  DEFAULT_BANNER_PATH,
  auditAdminAction,
  bestEffortPdsCrawl,
  loadSiteAssetImage,
  pdsErrorResponse,
  profileBlobPath,
  recommendedProfile,
  releaseAdminStub,
  requireAdmin,
} from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestPost({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: true, needStub: true });
  if (!ctx.ok) return ctx.response;
  try {
    const body = await request.json().catch(() => ({}));
    const patch = {};
    const assetOrigin = ctx.requestOrigin || ctx.siteOrigin;

    if (body?.applyDefaults) {
      const rec = recommendedProfile(new URL(ctx.siteOrigin).hostname);
      patch.displayName = typeof body.displayName === "string" ? body.displayName : rec.displayName;
      patch.description = typeof body.description === "string" ? body.description : rec.description;
      const [avatar, banner] = await Promise.all([
        loadSiteAssetImage(env, assetOrigin, DEFAULT_AVATAR_PATH),
        loadSiteAssetImage(env, assetOrigin, DEFAULT_BANNER_PATH),
      ]);
      if (avatar !== undefined) patch.avatar = avatar;
      if (banner !== undefined) patch.banner = banner;
    } else {
      if (typeof body?.displayName === "string") patch.displayName = body.displayName;
      if (typeof body?.description === "string") patch.description = body.description;
      if (body?.clearAvatar) patch.avatar = null;
      else if (body?.useDefaultAvatar) {
        if (!DEFAULT_AVATAR_PATH) return json({ ok: false, error: "No default avatar asset is configured" }, 400);
        const avatar = await loadSiteAssetImage(env, assetOrigin, DEFAULT_AVATAR_PATH);
        if (!avatar) return json({ ok: false, error: "Default avatar image could not be loaded" }, 404);
        patch.avatar = avatar;
      }
      if (body?.clearBanner) patch.banner = null;
      else if (body?.useDefaultBanner) {
        const banner = await loadSiteAssetImage(env, assetOrigin, DEFAULT_BANNER_PATH);
        if (!banner) return json({ ok: false, error: "Default banner image could not be loaded" }, 404);
        patch.banner = banner;
      }
    }

    if (!Object.keys(patch).length) {
      return json({ ok: false, error: "Send displayName, description, image flags, or applyDefaults: true" }, 400);
    }

    try {
      const res = await ctx.stub.updateProfile(ctx.siteOrigin, patch);
      const crawl = body?.requestCrawl === false ? null : await bestEffortPdsCrawl(ctx.stub, ctx.siteOrigin);
      await auditAdminAction(ctx.db, {
        actor: ctx.who.email,
        action: "pds_profile_update",
        subject: res.did,
        before: null,
        after: {
          displayName: res.profile?.displayName || null,
          hasAvatar: Boolean(res.profile?.avatar),
          hasBanner: Boolean(res.profile?.banner),
        },
        now: Date.now(),
      });
      return json({
        ok: true,
        ...res,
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
