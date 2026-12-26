// Plugins for functions/_middleware.js, in the shape Steve Krouse's Fabric
// uses (https://stevekrouse.com/_fabric/source/live/fabric/fabric.js).
//
// A handler takes (request, context, next) and returns a Response. It can
// answer by itself, call next() to reach the rest and change what comes back,
// or call next(changed) to change the request that the rest see. A plugin is a
// function that takes options and returns a handler. The first in the list is
// the outermost.
//
// `context` is { env, url, path, waitUntil }, and `pages`, which only the last
// handler uses to reach Cloudflare Pages. Steve's plugins also use
// `user`, `server` and `app`, which this site doesn't have, so a plugin that
// needs those won't run here unchanged.

export const compose = (handlers) => (request, context) => {
  const run = (i, current) =>
    handlers[i](current, context, (changed = current) => run(i + 1, changed));
  return run(0, request);
};

// Pages and their Markdown versions advertise endpoints in the Link header.
// `x-markdown-tokens` is what marks a response as a page's Markdown.
export function withPageLink(response, href, rel) {
  if (response.status === 101 || response.webSocket) return response;
  const isHtml = response.headers.get("Content-Type")?.toLowerCase().startsWith("text/html");
  if (!isHtml && !response.headers.has("x-markdown-tokens")) return response;
  if ((response.headers.get("Link") ?? "").includes(`rel="${rel}"`)) return response;
  const headers = new Headers(response.headers);
  headers.append("Link", `<${href}>; rel="${rel}"`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
