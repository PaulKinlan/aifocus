// The Fabric endpoints and suggested edits, as plugins (../plugins.js).

import { withPageLink } from "../plugins.js";
import { fabricHrefForPath, handleFabricRequest, parseFabricRoute } from "./router.js";
import { handleSuggestRequest, parseSuggestRoute } from "./suggest.js";

// Answers <scope>/_fabric/*, and links to it from every page.
export const fabric = () => async (request, { env, path, waitUntil }, next) => {
  if (parseFabricRoute(path)) return handleFabricRequest({ request, env, waitUntil });
  return withPageLink(await next(), fabricHrefForPath(path.replace(/\/+/g, "/")), "fabric");
};

// Answers /<essay>/api/suggest, and links to it from that essay. `isEssay`
// says which paths take suggestions.
export const suggestedEdits = ({ isEssay }) => async (request, { env, path, waitUntil }, next) => {
  const page = parseSuggestRoute(path);
  if (page && isEssay(page)) return handleSuggestRequest({ request, env, waitUntil });
  const response = await next();
  if (!response.ok || !isEssay(path)) return response;
  const segs = path.split("/").filter(Boolean);
  return withPageLink(response, `/${segs.join("/")}/api/suggest`, "suggest");
};
