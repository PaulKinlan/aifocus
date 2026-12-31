// Runtime lookup for built unlisted draft routes (public/_fabric-drafts.json).
//
// `hugo -D` builds `draft: true` posts in place at their final /<slug>/ URLs
// instead of a separate /drafts/ prefix, so static/_headers cannot match them
// with a wildcard rule. tools/fabric-build.mjs writes public/_fabric-drafts.json
// with every built draft route, and middleware / reader / grounding read it
// through env.ASSETS.

const draftCache = new WeakMap();

export function normalizeDraftPath(pathname) {
  let p = String(pathname ?? "").trim().split(/[?#]/)[0];
  if (!p) return "";
  p = p.replace(/\/+/g, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  if (p.toLowerCase().endsWith("/index.md")) {
    p = p.slice(0, -"/index.md".length) + "/";
  } else if (p.toLowerCase().endsWith(".md")) {
    p = p.slice(0, -".md".length);
    if (!p.endsWith("/")) p += "/";
  } else if (!p.endsWith("/")) {
    p += "/";
  }
  return p.toLowerCase();
}

export async function loadDraftPaths(env, origin = "https://aifoc.us") {
  const fetcher = env?.ASSETS;
  if (!fetcher || typeof fetcher.fetch !== "function") {
    return new Set();
  }
  if (draftCache.has(fetcher)) {
    return draftCache.get(fetcher);
  }

  let paths = new Set();
  try {
    const res = await fetcher.fetch(new Request(new URL("/_fabric-drafts.json", origin)));
    if (res?.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        paths = new Set(
          data
            .filter((item) => typeof item === "string" && item.trim())
            .map((item) => normalizeDraftPath(item))
            .filter(Boolean),
        );
      }
    }
  } catch {
    paths = new Set();
  }

  draftCache.set(fetcher, paths);
  return paths;
}

export async function isDraftPath(env, origin, pathname) {
  const fetcher = env?.ASSETS;
  if (!fetcher || typeof fetcher.fetch !== "function") return false;
  const normalized = normalizeDraftPath(pathname);
  if (!normalized || normalized === "/") return false;
  const drafts = await loadDraftPaths(env, origin);
  return drafts.has(normalized);
}
