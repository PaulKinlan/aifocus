import {
  DEFAULT_AVATAR_PATH,
  DEFAULT_BANNER_PATH,
  pdsErrorResponse,
  profileBlobPath,
  recommendedProfile,
  releaseAdminStub,
  requireAdmin,
} from "../../../_lib/pds-admin.js";
import { json } from "../../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const ctx = await requireAdmin(request, env, { sameOrigin: false, needDb: false, needStub: true });
  if (!ctx.ok) return ctx.response;
  try {
    try {
      const [identity, profile] = await Promise.all([
        ctx.stub.getIdentity(ctx.siteOrigin),
        ctx.stub.getProfile(ctx.siteOrigin),
      ]);
      return json({
        ok: true,
        identity,
        profile,
        avatarPath: profileBlobPath(identity.did, profile?.avatar),
        bannerPath: profileBlobPath(identity.did, profile?.banner),
        recommendedProfile: recommendedProfile(identity.handle),
        defaultAvatarPath: DEFAULT_AVATAR_PATH,
        defaultBannerPath: DEFAULT_BANNER_PATH,
      });
    } catch (err) {
      return pdsErrorResponse(err);
    }
  } finally {
    releaseAdminStub(ctx);
  }
}
