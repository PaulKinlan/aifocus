// Static route table mapping all Cloudflare Pages Function modules under
// `functions/` into a single Cloudflare Workers bundle.
//
// Enforced by tests/worker-router.test.mjs, which scans `functions/` dynamically
// to guarantee every endpoint file is registered here.

import * as wellKnownAtprotoDid from "../functions/.well-known/atproto-did.js";
import * as wellKnownDidJson from "../functions/.well-known/did.json.js";
import * as wellKnownStandardPublication from "../functions/.well-known/site.standard.publication.js";
import * as wellKnownWebfinger from "../functions/.well-known/webfinger.js";
import * as adminAtprotoCallback from "../functions/admin/atproto/callback.js";
import * as apCatchAll from "../functions/ap/[[path]].js";
import * as apiAccountAgents from "../functions/api/account-agents.js";
import * as apiAccount from "../functions/api/account.js";
import * as apiActivitypubDeliver from "../functions/api/activitypub/deliver.js";
import * as apiAdminAccounts from "../functions/api/admin/accounts.js";
import * as apiAdminAtprotoConnect from "../functions/api/admin/atproto/connect.js";
import * as apiAdminAtprotoDid from "../functions/api/admin/atproto/did.js";
import * as apiAdminAtprotoDisconnect from "../functions/api/admin/atproto/disconnect.js";
import * as apiAdminBlueskyAutopost from "../functions/api/admin/bluesky/autopost.js";
import * as apiAdminBlueskyBackfill from "../functions/api/admin/bluesky/backfill.js";
import * as apiAdminBlueskyDelete from "../functions/api/admin/bluesky/delete.js";
import * as apiAdminBlueskyDrafts from "../functions/api/admin/bluesky/drafts.js";
import * as apiAdminBlueskyIndex from "../functions/api/admin/bluesky/index.js";
import * as apiAdminBlueskyPublish from "../functions/api/admin/bluesky/publish.js";
import * as apiAdminBlueskyResponses from "../functions/api/admin/bluesky/responses.js";
import * as apiAdminBlueskySeed from "../functions/api/admin/bluesky/seed.js";
import * as apiAdminBlueskySkip from "../functions/api/admin/bluesky/skip.js";
import * as apiAdminBlueskyStats from "../functions/api/admin/bluesky/stats.js";
import * as apiAdminBlueskySyncDocs from "../functions/api/admin/bluesky/sync-docs.js";
import * as apiAdminCorpusIndex from "../functions/api/admin/corpus/index.js";
import * as apiAdminCorpusSync from "../functions/api/admin/corpus/sync.js";
import * as apiAdminDraftsAi from "../functions/api/admin/drafts/ai.js";
import * as apiAdminDrafts from "../functions/api/admin/drafts.js";
import * as apiAdminFabricComment from "../functions/api/admin/fabric/comment.js";
import * as apiAdminFabricPatch from "../functions/api/admin/fabric/patch.js";
import * as apiAdminFabricPr from "../functions/api/admin/fabric/pr.js";
import * as apiAdminFabricQueue from "../functions/api/admin/fabric/queue.js";
import * as apiAdminFabricReply from "../functions/api/admin/fabric/reply.js";
import * as apiAdminModerate from "../functions/api/admin/moderate.js";
import * as apiAdminOg from "../functions/api/admin/og.js";
import * as apiAdminPdsCrawl from "../functions/api/admin/pds/crawl.js";
import * as apiAdminPdsIndex from "../functions/api/admin/pds/index.js";
import * as apiAdminPdsProfileImage from "../functions/api/admin/pds/profile-image.js";
import * as apiAdminPdsProfile from "../functions/api/admin/pds/profile.js";
import * as apiAdminQueue from "../functions/api/admin/queue.js";
import * as apiAdminTrust from "../functions/api/admin/trust.js";
import * as apiAsk from "../functions/api/ask.js";
import * as apiAuthCallbackProvider from "../functions/api/auth/callback/[provider].js";
import * as apiAuthClientMetadata from "../functions/api/auth/client-metadata.js";
import * as apiAuthLogout from "../functions/api/auth/logout.js";
import * as apiAuthMe from "../functions/api/auth/me.js";
import * as apiAuthPasskeyStep from "../functions/api/auth/passkey/[step].js";
import * as apiAuthStartProvider from "../functions/api/auth/start/[provider].js";
import * as apiBlueskyAutopost from "../functions/api/bluesky/autopost.js";
import * as apiBlueskyCheck from "../functions/api/bluesky/check.js";
import * as apiEditor from "../functions/api/editor.js";
import * as apiReaderAnnotations from "../functions/api/reader/annotations.js";
import * as apiReaderBluesky from "../functions/api/reader/bluesky.js";
import * as apiReaderReactions from "../functions/api/reader/reactions.js";
import * as apiReaderState from "../functions/api/reader/state.js";
import * as apiReports from "../functions/api/reports.js";
import * as apiSearch from "../functions/api/search.js";
import * as oauthCatchAll from "../functions/oauth/[[path]].js";
import * as ogCatchAll from "../functions/og/[[path]].js";
import * as xrpcCatchAll from "../functions/xrpc/[[path]].js";

const EXACT_ENTRIES = [
  ["/.well-known/atproto-did", "functions/.well-known/atproto-did.js", wellKnownAtprotoDid],
  ["/.well-known/did.json", "functions/.well-known/did.json.js", wellKnownDidJson],
  ["/.well-known/site.standard.publication", "functions/.well-known/site.standard.publication.js", wellKnownStandardPublication],
  ["/.well-known/webfinger", "functions/.well-known/webfinger.js", wellKnownWebfinger],
  ["/admin/atproto/callback", "functions/admin/atproto/callback.js", adminAtprotoCallback],
  ["/api/account-agents", "functions/api/account-agents.js", apiAccountAgents],
  ["/api/account", "functions/api/account.js", apiAccount],
  ["/api/activitypub/deliver", "functions/api/activitypub/deliver.js", apiActivitypubDeliver],
  ["/api/admin/accounts", "functions/api/admin/accounts.js", apiAdminAccounts],
  ["/api/admin/atproto/connect", "functions/api/admin/atproto/connect.js", apiAdminAtprotoConnect],
  ["/api/admin/atproto/did", "functions/api/admin/atproto/did.js", apiAdminAtprotoDid],
  ["/api/admin/atproto/disconnect", "functions/api/admin/atproto/disconnect.js", apiAdminAtprotoDisconnect],
  ["/api/admin/bluesky/autopost", "functions/api/admin/bluesky/autopost.js", apiAdminBlueskyAutopost],
  ["/api/admin/bluesky/backfill", "functions/api/admin/bluesky/backfill.js", apiAdminBlueskyBackfill],
  ["/api/admin/bluesky/delete", "functions/api/admin/bluesky/delete.js", apiAdminBlueskyDelete],
  ["/api/admin/bluesky/drafts", "functions/api/admin/bluesky/drafts.js", apiAdminBlueskyDrafts],
  ["/api/admin/bluesky", "functions/api/admin/bluesky/index.js", apiAdminBlueskyIndex],
  ["/api/admin/bluesky/publish", "functions/api/admin/bluesky/publish.js", apiAdminBlueskyPublish],
  ["/api/admin/bluesky/responses", "functions/api/admin/bluesky/responses.js", apiAdminBlueskyResponses],
  ["/api/admin/bluesky/seed", "functions/api/admin/bluesky/seed.js", apiAdminBlueskySeed],
  ["/api/admin/bluesky/skip", "functions/api/admin/bluesky/skip.js", apiAdminBlueskySkip],
  ["/api/admin/bluesky/stats", "functions/api/admin/bluesky/stats.js", apiAdminBlueskyStats],
  ["/api/admin/bluesky/sync-docs", "functions/api/admin/bluesky/sync-docs.js", apiAdminBlueskySyncDocs],
  ["/api/admin/corpus", "functions/api/admin/corpus/index.js", apiAdminCorpusIndex],
  ["/api/admin/corpus/sync", "functions/api/admin/corpus/sync.js", apiAdminCorpusSync],
  ["/api/admin/drafts/ai", "functions/api/admin/drafts/ai.js", apiAdminDraftsAi],
  ["/api/admin/drafts", "functions/api/admin/drafts.js", apiAdminDrafts],
  ["/api/admin/fabric/comment", "functions/api/admin/fabric/comment.js", apiAdminFabricComment],
  ["/api/admin/fabric/patch", "functions/api/admin/fabric/patch.js", apiAdminFabricPatch],
  ["/api/admin/fabric/pr", "functions/api/admin/fabric/pr.js", apiAdminFabricPr],
  ["/api/admin/fabric/queue", "functions/api/admin/fabric/queue.js", apiAdminFabricQueue],
  ["/api/admin/fabric/reply", "functions/api/admin/fabric/reply.js", apiAdminFabricReply],
  ["/api/admin/moderate", "functions/api/admin/moderate.js", apiAdminModerate],
  ["/api/admin/og", "functions/api/admin/og.js", apiAdminOg],
  ["/api/admin/pds/crawl", "functions/api/admin/pds/crawl.js", apiAdminPdsCrawl],
  ["/api/admin/pds", "functions/api/admin/pds/index.js", apiAdminPdsIndex],
  ["/api/admin/pds/profile-image", "functions/api/admin/pds/profile-image.js", apiAdminPdsProfileImage],
  ["/api/admin/pds/profile", "functions/api/admin/pds/profile.js", apiAdminPdsProfile],
  ["/api/admin/queue", "functions/api/admin/queue.js", apiAdminQueue],
  ["/api/admin/trust", "functions/api/admin/trust.js", apiAdminTrust],
  ["/api/ask", "functions/api/ask.js", apiAsk],
  ["/api/auth/client-metadata", "functions/api/auth/client-metadata.js", apiAuthClientMetadata],
  ["/api/auth/logout", "functions/api/auth/logout.js", apiAuthLogout],
  ["/api/auth/me", "functions/api/auth/me.js", apiAuthMe],
  ["/api/bluesky/autopost", "functions/api/bluesky/autopost.js", apiBlueskyAutopost],
  ["/api/bluesky/check", "functions/api/bluesky/check.js", apiBlueskyCheck],
  ["/api/editor", "functions/api/editor.js", apiEditor],
  ["/api/reader/annotations", "functions/api/reader/annotations.js", apiReaderAnnotations],
  ["/api/reader/bluesky", "functions/api/reader/bluesky.js", apiReaderBluesky],
  ["/api/reader/reactions", "functions/api/reader/reactions.js", apiReaderReactions],
  ["/api/reader/state", "functions/api/reader/state.js", apiReaderState],
  ["/api/reports", "functions/api/reports.js", apiReports],
  ["/api/search", "functions/api/search.js", apiSearch],
];

const EXACT_ROUTES = new Map(EXACT_ENTRIES.map(([routePath, file, mod]) => [routePath, { file, mod }]));

const PARAM_ROUTES = [
  {
    regex: /^\/api\/auth\/callback\/([^/]+)$/,
    param: "provider",
    file: "functions/api/auth/callback/[provider].js",
    mod: apiAuthCallbackProvider,
  },
  {
    regex: /^\/api\/auth\/passkey\/([^/]+)$/,
    param: "step",
    file: "functions/api/auth/passkey/[step].js",
    mod: apiAuthPasskeyStep,
  },
  {
    regex: /^\/api\/auth\/start\/([^/]+)$/,
    param: "provider",
    file: "functions/api/auth/start/[provider].js",
    mod: apiAuthStartProvider,
  },
];

const CATCHALL_ROUTES = [
  { prefix: "/ap", file: "functions/ap/[[path]].js", mod: apCatchAll },
  { prefix: "/oauth", file: "functions/oauth/[[path]].js", mod: oauthCatchAll },
  { prefix: "/og", file: "functions/og/[[path]].js", mod: ogCatchAll },
  { prefix: "/xrpc", file: "functions/xrpc/[[path]].js", mod: xrpcCatchAll },
];

export const REGISTERED_FUNCTION_FILES = [
  ...EXACT_ENTRIES.map(([, file]) => file),
  ...PARAM_ROUTES.map((r) => r.file),
  ...CATCHALL_ROUTES.map((r) => r.file),
].sort();

function normalizeRoutePath(pathname) {
  const raw = String(pathname ?? "/");
  if (raw === "/") return "/";
  return raw.length > 1 && raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function matchRoute(pathname) {
  const normalized = normalizeRoutePath(pathname);

  const exact = EXACT_ROUTES.get(normalized);
  if (exact) {
    return { file: exact.file, mod: exact.mod, params: {} };
  }

  for (const route of PARAM_ROUTES) {
    const match = route.regex.exec(normalized);
    if (match) {
      return {
        file: route.file,
        mod: route.mod,
        params: { [route.param]: safeDecode(match[1]) },
      };
    }
  }

  for (const route of CATCHALL_ROUTES) {
    if (normalized === route.prefix) {
      return { file: route.file, mod: route.mod, params: { path: [] } };
    }
    if (normalized.startsWith(`${route.prefix}/`)) {
      const rest = normalized.slice(route.prefix.length + 1);
      const segments = rest ? rest.split("/").map(safeDecode) : [];
      return { file: route.file, mod: route.mod, params: { path: segments } };
    }
  }

  return null;
}

const METHOD_EXPORTS = [
  ["GET", "onRequestGet"],
  ["HEAD", "onRequestHead"],
  ["POST", "onRequestPost"],
  ["PUT", "onRequestPut"],
  ["PATCH", "onRequestPatch"],
  ["DELETE", "onRequestDelete"],
  ["OPTIONS", "onRequestOptions"],
];

function allowedMethods(mod) {
  const methods = [];
  for (const [method, exportName] of METHOD_EXPORTS) {
    if (typeof mod?.[exportName] === "function") methods.push(method);
  }
  if (typeof mod?.onRequestGet === "function" && !methods.includes("HEAD")) {
    methods.push("HEAD");
  }
  return methods;
}

export async function dispatchRoute(mod, context) {
  const method = String(context?.request?.method || "GET").toUpperCase();
  const specificName = METHOD_EXPORTS.find(([m]) => m === method)?.[1];
  let handler = specificName && typeof mod?.[specificName] === "function" ? mod[specificName] : null;
  if (!handler && method === "HEAD" && typeof mod?.onRequestGet === "function") {
    handler = mod.onRequestGet;
  }
  if (!handler && typeof mod?.onRequest === "function") {
    handler = mod.onRequest;
  }
  if (!handler) {
    const allow = allowedMethods(mod);
    return new Response("Method Not Allowed", {
      status: 405,
      headers: allow.length > 0 ? { Allow: allow.join(", ") } : {},
    });
  }
  return handler(context);
}
