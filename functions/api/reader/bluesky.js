import { getEssayBlueskyDiscussion } from "../../_lib/bluesky-social.js";
import { moderateDiscussion } from "../../_lib/bluesky-moderation.js";
import { json, normalizePostPath } from "../../_lib/reader.js";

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
