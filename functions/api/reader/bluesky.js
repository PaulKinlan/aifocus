import { getEssayBlueskyDiscussion } from "../../_lib/bluesky-social.js";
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

  const data = await getEssayBlueskyDiscussion(env, {
    origin: url.origin,
    post,
  });

  return json(data, 200, {
    "Cache-Control": "public, max-age=180, stale-while-revalidate=600",
  });
}
