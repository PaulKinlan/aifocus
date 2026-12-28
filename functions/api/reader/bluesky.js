import { getEssayBlueskyDiscussion } from "../../_lib/bluesky-social.js";
import { moderateDiscussion } from "../../_lib/bluesky-moderation.js";
import { hashIp, isPublishedPage, json, normalizePostPath, reserveReadEvent } from "../../_lib/reader.js";

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const rawPost = url.searchParams.get("post") || "";
  if (rawPost.startsWith("//") || rawPost.includes("\\")) {
    return json({ error: "Invalid post path" }, 400);
  }
  const post = normalizePostPath(rawPost);
  if (!post) {
    return json({ error: "Invalid post path" }, 400);
  }

  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  // A cache miss calls several Bluesky services and writes a cache row keyed
  // by `post`, so spend the shared read budget first and then accept only
  // pages this site has published.
  let ipHash = null;
  try {
    ipHash = await hashIp(db, request.headers.get("CF-Connecting-IP"));
  } catch (err) {
    console.error("reader bluesky: ip hash failed, using the shared bucket", err?.message || err);
  }
  const budget = await reserveReadEvent(db, ipHash);
  if (budget === "limited") return json({ error: "Too many reader requests. Please try again later." }, 429);
  if (budget === "error") return json({ error: "Bluesky responses are unavailable. Please try again later." }, 503);
  if (!(await isPublishedPage(env, url.origin, post))) return json({ error: "Unknown post" }, 404);

  const raw = await getEssayBlueskyDiscussion(env, {
    origin: url.origin,
    post,
  });
  // Only allow-listed people and approved responses are shown; others wait
  // for review in /admin/.
  const data = await moderateDiscussion(env, raw);

  return json(data, 200, {
    "Cache-Control": "public, max-age=180, stale-while-revalidate=600",
  });
}
