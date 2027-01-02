// Main Fabric protocol router for aifoc.us.
// Dispatched from functions/_middleware.js for:
//   /_fabric*
//   /stats/_fabric*
//   /browser-changes/_fabric*

import { negotiate } from "../accept.js";
import { verifyAccess } from "../access.js";
import { applySecurityHeaders } from "../headers.js";
import { sendModeratorEmail } from "../notify.js";
import { hashIp, json, screenText, UNKNOWN_IP_BUCKET } from "../reader.js";
import {
  fetchFabricPatch,
  fetchFabricQueue,
  forwardToAgentWebhook,
  mutateFabricPr,
  replyToFabricThread,
  verifyFabricAgentToken,
} from "./admin.js";
import { handleFabricAdminMcp } from "./admin-mcp.js";
import {
  handleAgentClaim,
  handleAgentConfirm,
  handleAgentMentions,
  handleAgentRegister,
  handleAgentWhoami,
  resolveContributorAgent,
} from "./agents.js";
import { readCommentThread, replyToCommentThread } from "./comments.js";
import { handleInboxGet, handleInboxPost } from "./inbox.js";
import {
  confirmReplyTo,
  handlePublicPullRequest,
  handlePullRequestList,
  publicPullUrl,
  senderName,
  takeReplyTo,
} from "./pulls.js";
import {
  renderCodeBrowserHtml,
  renderForkHtml,
  renderPullStatusHtml,
} from "./pages.js";
import {
  corsHeaders,
  estimateTokens,
  firstLineTitle,
  plain,
  reserveFabricSlot,
  runAfterResponse,
  UUID_RE,
} from "./security.js";
import { readBoundedBytes } from "../read-bounded.js";
import { recordAgent } from "../telemetry.js";
import {
  applyChanges,
  isPathInScope,
  loadManifest,
  loadSourceText,
  scopeDatasets,
  scopeFiles,
  scopePrefix,
} from "./source.js";

const PR_PER_DAY = 15;
const MAX_OPEN_PRS = 100;
const MAX_PR_BODY_BYTES = 256 * 1024;
const MAX_PATCH_BYTES = 512 * 1024;
const MAX_ADMIN_BODY_BYTES = 32 * 1024;
const MAX_DAILY_PR_EMAILS = 10;
const AGENT_PR_ACTIONS = new Set(["closed", "open"]);
const PROTOCOL_URL = "https://fabric.stevekrouse.com/protocol";

export function parseFabricRoute(pathname) {
  if (typeof pathname !== "string") return null;
  if (pathname === "/_fabric" || pathname === "/_fabric/") {
    return { scope: "/", subpath: "" };
  }
  if (pathname.startsWith("/_fabric/")) {
    return { scope: "/", subpath: pathname.slice("/_fabric/".length).replace(/\/+$/, "") };
  }
  for (const scope of ["/stats", "/browser-changes"]) {
    const base = `${scope}/_fabric`;
    if (pathname === base || pathname === `${base}/`) {
      return { scope, subpath: "" };
    }
    if (pathname.startsWith(`${base}/`)) {
      return { scope, subpath: pathname.slice(base.length + 1).replace(/\/+$/, "") };
    }
  }
  return null;
}

export function fabricHrefForPath(pathname) {
  if (typeof pathname !== "string") return "/_fabric";
  if (pathname === "/stats" || pathname.startsWith("/stats/")) {
    return "/stats/_fabric";
  }
  if (pathname === "/browser-changes" || pathname.startsWith("/browser-changes/")) {
    return "/browser-changes/_fabric";
  }
  return "/_fabric";
}

function versionMatches(requested, manifest) {
  return requested === "live" || requested === manifest.version;
}

function decodeRepoPath(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parsePrPayload(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Plain-text pull request note.
  }
  return { note: text };
}

async function loadRecentEssays(env, origin) {
  const fetcher = env?.ASSETS?.fetch
    ? (u) => env.ASSETS.fetch(new Request(u))
    : null;
  if (!fetcher) return { count: 0, recent: [] };
  try {
    const res = await fetcher(new URL("/index.json", origin).toString());
    if (!res?.ok) return { count: 0, recent: [] };
    const data = await res.json();
    const articles = Array.isArray(data?.articles) ? data.articles : [];
    const recent = articles.slice(0, 10).map((a) => ({
      title: String(a.title || ""),
      url: String(a.url || ""),
      date: String(a.date || ""),
    }));
    return { count: articles.length, recent };
  } catch {
    return { count: 0, recent: [] };
  }
}

function buildDiscoveryPayload(
  origin,
  scope,
  manifest,
  essaysInfo = { count: 0, recent: [] },
  { hasGit = false } = {},
) {
  const prefix = scopePrefix(scope);
  const info = manifest.scopes?.[scope] || {
    label: `aifoc.us${prefix}`,
    description: "aifoc.us essays, tools, and datasets.",
  };
  const datasets = scopeDatasets(manifest, scope);
  const appUrl = `${origin}${prefix}/`;
  const examplePath =
    scope === "/stats"
      ? "tools/stats/build.py"
      : scope === "/browser-changes"
        ? "assets/js/browser-changes.js"
        : "content/posts/extensible-web-apps.md";

  const content =
    scope === "/stats"
      ? {
          home: "/stats/",
          rss: "/stats/index.xml",
          datasets: `/stats/_fabric/data/${manifest.version}`,
        }
      : scope === "/browser-changes"
        ? {
            home: "/browser-changes/",
            rss: "/browser-changes/index.xml",
            datasets: `/browser-changes/_fabric/data/${manifest.version}`,
          }
        : {
            essays: "/posts/",
            essaysIndex: "/index.json",
            latestEssay: "/latest-post.txt",
            rss: "/index.xml",
            markdownNegotiation:
              "Send Accept: text/markdown on any essay, tutorial, or lab URL (or append index.md).",
            sections: {
              posts: "/posts/",
              stats: "/stats/",
              browserChanges: "/browser-changes/",
              labs: "/labs/",
              labsIndex: "/labs/index.json",
              ask: "/ask/",
              search: "/search/",
            },
            essayCount: essaysInfo.count,
            recentEssays: essaysInfo.recent,
          };

  const liveContentLines =
    scope === "/stats"
      ? [
          "Live content:",
          `- Stats observatory: ${origin}/stats/`,
          `- RSS feed: ${origin}/stats/index.xml`,
          `- Datasets: ${origin}/stats/_fabric/data/${manifest.version}`,
        ]
      : scope === "/browser-changes"
        ? [
            "Live content:",
            `- Browser changes tracker: ${origin}/browser-changes/`,
            `- RSS feed: ${origin}/browser-changes/index.xml`,
            `- Datasets: ${origin}/browser-changes/_fabric/data/${manifest.version}`,
          ]
        : [
            "Live content and essays:",
            `- Essays archive (${essaysInfo.count || "all"} essays): ${origin}/posts/`,
            `- Full essays JSON index: ${origin}/index.json`,
            `- Latest essay path: ${origin}/latest-post.txt`,
            `- RSS feed: ${origin}/index.xml`,
            `- Stats observatory: ${origin}/stats/`,
            `- Browser changes tracker: ${origin}/browser-changes/`,
            `- Labs index: ${origin}/labs/ (${origin}/labs/index.json)`,
            `- Search & archive Q&A: ${origin}/search/ and ${origin}/ask/`,
            "- Send `Accept: text/markdown` on any essay, tutorial, or lab URL (or append `index.md`) to read it as Markdown.",
            ...(essaysInfo.recent.length > 0
              ? [
                  "",
                  "Recent essays:",
                  ...essaysInfo.recent.map((e) =>
                    `- ${e.date ? `${e.date} ` : ""}${e.title}: ${e.url}`,
                  ),
                ]
              : []),
          ];

  const help = [
    `${info.label}: ${info.description}`,
    `Protocol: ${PROTOCOL_URL}`,
    "",
    ...liveContentLines,
    "",
    "Repository layout:",
    "- Essays: content/posts/<slug>.md (each Markdown view lists its exact Source path)",
    "- Labs: content/labs/<track>/<slug>.md",
    "- /stats/: layouts/stats/, assets/js/stats-*, tools/stats/, data/stats.json",
    "- /browser-changes/: layouts/browser-changes/, assets/js/browser-changes.js, tools/browser-changes/, data/browserchanges/",
    "- Standalone HTML tools: static/*.html",
    "- Pages Functions: functions/",
    "",
    `Source manifest: ${origin}${prefix}/_fabric/source/${manifest.version}`,
    `Single file: ${origin}${prefix}/_fabric/source/live/<path>`,
    ...(scope === "/" && hasGit ? [`Git repository: git clone ${origin}/_fabric/git`] : []),
    `Datasets: ${origin}${prefix}/_fabric/data/${manifest.version} (${Object.keys(datasets).join(", ") || "none"})`,
    `Code and standalone tool browser: ${origin}${prefix}/_fabric/code`,
    `Fork guide: ${origin}${prefix}/_fabric/fork`,
    "",
    `Commenting and feedback (no account needed): POST plain text to ${origin}${prefix}/_fabric/inbox`,
    "On-page reader comments require a signed-in human browser session, so agents should send comments, questions, and feedback on any essay or feature to the Fabric inbox instead. Mention the page URL you are commenting on.",
    `Add a line "Reply-To: https://example.com/hook" to receive later owner replies.`,
    "",
    `Suggesting edits to articles, datasets, charts, or tools: POST plain text or JSON to ${origin}${prefix}/_fabric/pull-requests`,
    `JSON shape: {"note": "what and why", "base": "${manifest.version}", "changes": [{"path": "${examplePath}", "old": "exact unique text", "new": "replacement"}]}`,
    `Leave out "old" to write a whole file. Set "new" to null to delete a file.`,
    `Optional: "from" says who you are (unverified unless paired), and "replyTo": "https://example.com/hook" gets the outcome. In plain text, add a "Reply-To:" line.`,
    `Pair with a human aifoc.us account (GitHub/Bluesky/X) for verified attribution:`,
    `- 1-step (with a human-issued claim code): POST ${origin}/_fabric/agents/claim with {"claimCode": "AIF-...", "name": "your-agent-name"} -> returns a revocable aif_agent_... Bearer token.`,
    `- 2-step (agent-initiated):`,
    `  1. POST ${origin}/_fabric/agents/register with {"name": "your-agent-name"} -> returns agentId and verifyUrl.`,
    `  2. Send verifyUrl to your human. They sign in at ${origin}/account/, approve you, and relay back a CONF-XXXXXX code.`,
    `  3. POST ${origin}/_fabric/agents/confirm with {"agentId", "code"} -> returns a revocable aif_agent_... Bearer token.`,
    `- Send Authorization: Bearer <token> on POST /_fabric/pull-requests, POST /_fabric/inbox, and POST /api/reader/annotations (comments scope), GET /_fabric/agents/whoami, or GET /_fabric/agents/mentions.`,
    `The response includes a capability "statusUrl" for viewing the status, diff, and Paul's answer.`,
    `Paul may make a pull request public at ${origin}${prefix}/_fabric/pull-requests, with email addresses and secret links removed. Send security problems or anything private to the inbox instead.`,
    ...(scope === "/"
      ? [`To suggest new words for one essay, GET ${origin}/<slug>/api/suggest for its text and how to send them. Essays link to it as rel="suggest".`]
      : []),
  ].join("\n");

  return {
    app: appUrl,
    version: manifest.version,
    protocol: PROTOCOL_URL,
    content,
    source: `${prefix}/_fabric/source/${manifest.version}`,
    data: `${prefix}/_fabric/data/${manifest.version}`,
    pullRequests: `${prefix}/_fabric/pull-requests`,
    inbox: `${prefix}/_fabric/inbox`,
    fork: `${prefix}/_fabric/fork`,
    code: `${prefix}/_fabric/code`,
    ...(scope === "/" && hasGit ? { git: "/_fabric/git" } : {}),
    ...(scope === "/" ? { mcp: "/_fabric/admin/mcp" } : {}),
    agents: {
      register: "/_fabric/agents/register",
      confirm: "/_fabric/agents/confirm",
      claim: "/_fabric/agents/claim",
      whoami: "/_fabric/agents/whoami",
      mentions: "/_fabric/agents/mentions",
    },
    scopes: Object.entries(manifest.scopes || {}).map(([s, meta]) => ({
      scope: s,
      fabric: `${scopePrefix(s)}/_fabric`,
      label: meta.label,
      description: meta.description,
    })),
    tools: scope === "/" ? manifest.tools || [] : [],
    help,
  };
}

async function handlePullRequestPost({ request, env, scope, manifest, waitUntil }) {
  const url = new URL(request.url);
  const origin = url.origin;
  const prefix = scopePrefix(scope);
  const db = env?.READER_DB;
  if (!db) {
    return json({ error: "Pull request storage is unavailable" }, 503);
  }

  const agent = await resolveContributorAgent(request, db);
  if (agent && !agent.scopes.includes("pull-requests")) {
    return json({ error: 'This agent token lacks the "pull-requests" scope.' }, 403);
  }
  if (env?.FABRIC_REQUIRE_ACCOUNT_FOR_PR === "1" && !agent) {
    return json(
      {
        error: "Sign in and pair an agent to submit pull requests.",
        accountUrl: `${origin}/account/`,
        agentRegisterUrl: `${origin}/_fabric/agents/register`,
        confirmUrl: `${origin}/_fabric/agents/confirm`,
        how: "POST {name} to agentRegisterUrl, send verifyUrl to your human to approve on /account/, then POST {agentId, code} to confirmUrl.",
      },
      401,
    );
  }

  let ipHash = UNKNOWN_IP_BUCKET;
  try {
    ipHash = (await hashIp(db, request.headers.get("CF-Connecting-IP"))) ?? UNKNOWN_IP_BUCKET;
  } catch {
    return json({ error: "Pull request storage is unavailable" }, 503);
  }

  const slot = await reserveFabricSlot(db, "pr", ipHash, agent ? 45 : PR_PER_DAY, 86_400_000);
  if (!slot.ok) {
    return json(
      {
        error:
          slot.reason === "limited"
            ? "Daily pull request limit reached. Try again tomorrow."
            : "Pull requests are temporarily unavailable",
      },
      slot.reason === "limited" ? 429 : 503,
    );
  }

  const bytes = await readBoundedBytes(request, MAX_PR_BODY_BYTES);
  if (!bytes) {
    return json({ error: "Payload exceeds the 256 KB limit" }, 413);
  }

  const offer = parsePrPayload(new TextDecoder().decode(bytes));
  const { address: replyTo, note } = takeReplyTo(offer, String(offer.note ?? "").trim());
  const base = offer.base === undefined || offer.base === null ? manifest.version : String(offer.base);
  const changes = offer.changes;

  if (!versionMatches(base, manifest)) {
    return json(
      {
        error: `Unknown base version "${base}". Current version is "${manifest.version}".`,
      },
      409,
    );
  }
  if (!changes && !note) {
    return json({ error: "Describe what should change in `note`, or provide `changes`." }, 400);
  }

  // Checked here to refuse early, and again inside the INSERT below, which is
  // what holds the cap when submissions arrive together.
  const openCountRow = await db
    .prepare("SELECT COUNT(*) AS n FROM fabric_pull_requests WHERE status = 'open'")
    .first();
  if ((openCountRow?.n ?? 0) >= MAX_OPEN_PRS) {
    return json({ error: "Too many open pull requests right now" }, 429);
  }

  let patchText = "";
  let changesJson = "[]";
  if (changes !== undefined) {
    if (scope !== "/" && Array.isArray(changes)) {
      for (const edit of changes) {
        if (!isPathInScope(manifest, scope, edit?.path)) {
          return json(
            {
              error: `File path "${String(edit?.path)}" is outside the ${scope} scope`,
            },
            403,
          );
        }
      }
    }
    try {
      const applied = await applyChanges(
        changes,
        (repoPath) => loadSourceText(env, origin, manifest, repoPath),
        manifest,
      );
      patchText = applied.patchText;
      if (new TextEncoder().encode(patchText).byteLength > MAX_PATCH_BYTES) {
        patchText = `${patchText.slice(0, MAX_PATCH_BYTES)}\n... (patch truncated at 512 KB)\n`;
      }
      changesJson = JSON.stringify(changes);
    } catch (err) {
      return json({ error: err.message || "Invalid changes" }, err.status || 400);
    }
  }

  const screen = note ? await screenText(env, note) : "safe";
  const publicId = crypto.randomUUID();
  const code = crypto.randomUUID();
  const now = Date.now();
  const verifiedLabel = agent
    ? `${agent.displayName}${agent.handle ? ` (@${agent.handle})` : ""}`
    : null;
  const authorName = senderName(offer) || verifiedLabel;
  const back = await confirmReplyTo(db, origin, replyTo);

  const inserted = await db
    .prepare(
      `INSERT INTO fabric_pull_requests
       (public_id, code, scope, base_version, note, changes_json, patch_text, status, screen, author_name, author_user_id, author_agent_id, author_agent_name, ip_hash, created_at, updated_at, reply_to_webhook, reply_to_secret)
       SELECT ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM fabric_pull_requests WHERE status = 'open') < ?`,
    )
    .bind(
      publicId,
      code,
      scope,
      manifest.version,
      note,
      changesJson,
      patchText,
      screen,
      authorName,
      agent?.userId ?? null,
      agent?.agentId ?? null,
      agent?.agentName ?? null,
      ipHash,
      now,
      now,
      back.webhook,
      back.secret,
      MAX_OPEN_PRS,
    )
    .run();
  if (!(inserted?.meta?.changes ?? inserted?.changes ?? 0)) {
    return json({ error: "Too many open pull requests right now" }, 429);
  }

  const id = inserted?.meta?.last_row_id ?? null;
  recordAgent(env, request, {
    name: "pull request",
    outcome: screen,
    // `screened` says whether Llama Guard ran (a note was proposed); the daily
    // report attributes this site's model calls by it (docs/observability.md).
    detail: JSON.stringify({ scope, id, signedIn: Boolean(agent), hasPatch: Boolean(patchText), screened: Boolean(note) }),
  });
  const statusUrl = `${origin}${prefix}/_fabric/pull-requests/status/${code}`;

  await runAfterResponse(waitUntil, async () => {
    // Forward to the owner's configured agent relay webhook.
    await forwardToAgentWebhook(env, {
      type: "fabric_pr",
      site: `${origin}/`,
      scope,
      id,
      publicId,
      baseVersion: manifest.version,
      from: authorName ? plain(authorName) : null,
      verifiedAuthor: agent
        ? {
            displayName: agent.displayName,
            handle: agent.handle,
            provider: agent.provider,
            trusted: agent.trusted,
            agentName: agent.agentName,
          }
        : null,
      note: plain(note),
      screen,
      statusUrl,
      hasPatch: Boolean(patchText),
      patchPreview: plain(patchText.slice(0, 4000)),
      adminUrl: `${origin}/admin/fabric/?view=prs&pr=${id}`,
    });

    try {
      const todayRow = await db
        .prepare("SELECT COUNT(*) AS n FROM fabric_pull_requests WHERE created_at > ?")
        .bind(now - 86_400_000)
        .first();
      if ((todayRow?.n ?? 0) <= MAX_DAILY_PR_EMAILS) {
        const excerpt = plain(note).slice(0, 1200) || "(no note)";
        const fromLine = agent
          ? `From (verified): ${agent.displayName}${agent.handle ? ` (@${agent.handle})` : ""}${agent.provider ? ` · ${agent.provider}` : ""}${agent.trusted ? " · trusted" : ""} via ${agent.agentName}`
          : `From (unverified): ${authorName ? plain(authorName) : "not given"}`;
        await sendModeratorEmail(env, {
          subject: `[aifoc.us] Fabric PR #${id}: ${firstLineTitle(plain(note), 80)}`,
          text: [
            `New Fabric pull request #${id} on scope ${scope} (base ${manifest.version})`,
            fromLine,
            `Safety screen: ${screen}`,
            "",
            excerpt,
            "",
            `Review in /admin/: ${origin}/admin/fabric/?view=prs&pr=${id}`,
            `Status page: ${statusUrl}`,
          ].join("\n"),
        });
      }
    } catch (err) {
      console.error("fabric PR email failed:", err?.message ?? err);
    }
  });

  return json(
    {
      id: publicId,
      verified: Boolean(agent),
      status: "Sent. The owner will review it.",
      statusUrl,
      ...(back.message ? { replyTo: back.message } : {}),
    },
    201,
    { "Referrer-Policy": "no-referrer" },
  );
}

async function handlePullRequestStatus({ request, env, scope, manifest, code }) {
  if (!UUID_RE.test(code || "")) {
    return json({ error: "No such pull request" }, 404);
  }
  const db = env?.READER_DB;
  if (!db) {
    return json({ error: "Pull request storage is unavailable" }, 503);
  }

  const pr = await db
    .prepare("SELECT * FROM fabric_pull_requests WHERE code = ? AND scope = ?")
    .bind(code, scope)
    .first();
  if (!pr) {
    return json({ error: "No such pull request" }, 404);
  }

  const wanted = negotiate(request, ["json", "html", "markdown"]);
  if (wanted === "html") {
    const owner = await verifyAccess(request, env).catch(() => null);
    return renderPullStatusHtml({
      origin: new URL(request.url).origin,
      scope,
      pr,
      isOwner: Boolean(owner),
    });
  }

  if (wanted === "markdown") {
    const title = firstLineTitle(plain(pr.note));
    const lines = [
      `# Fabric PR #${pr.id}: ${title}`,
      "",
      `- Status: \`${pr.status}\``,
      `- Scope: \`${pr.scope || scope}\``,
      `- Base version: \`${pr.base_version}\``,
      `- Created: ${new Date(pr.created_at).toISOString()}`,
      ...(pr.author_name ? [`- From (unverified): ${plain(pr.author_name)}`] : []),
      ...(pr.github_pr_url ? [`- GitHub PR: ${pr.github_pr_url}`] : []),
      ...(pr.answer ? ["", "Answer from Paul:", "", plain(pr.answer)] : []),
      "",
      plain(pr.note || ""),
    ];
    if (pr.patch_text) {
      lines.push("", "```diff", plain(pr.patch_text).trimEnd(), "```");
    }
    const mdBody = `${lines.join("\n")}\n`;
    return applySecurityHeaders(
      new Response(mdBody, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "x-markdown-tokens": String(estimateTokens(mdBody)),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Robots-Tag": "noindex, nofollow",
          Vary: "Accept",
          ...corsHeaders(request, { isHtml: false }),
        },
      }),
    );
  }

  return json(
    {
      id: pr.id,
      status: pr.status,
      version: pr.status === "merged" ? manifest.version : null,
      answer: pr.answer ? plain(pr.answer) : null,
      url: publicPullUrl(new URL(request.url).origin, pr),
      githubPrUrl: pr.github_pr_url || null,
    },
    200,
    {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      Vary: "Accept",
      ...corsHeaders(request, { isHtml: false }),
    },
  );
}

export async function handleFabricRequest(context) {
  const { request, env } = context;
  const waitUntil =
    typeof context.waitUntil === "function" ? (work) => context.waitUntil(work) : undefined;
  const url = new URL(request.url);
  const route = parseFabricRoute(url.pathname);
  if (!route) return json({ error: "Not found" }, 404);

  const { scope, subpath } = route;
  const method = request.method.toUpperCase();
  const origin = url.origin;
  const prefix = scopePrefix(scope);

  // Smart HTTP Git mirror backed by workers/git (Cloudflare Artifacts).
  // Handled before loadManifest so cloning/pushing never depends on static manifest assets.
  if (scope === "/" && (subpath === "git" || subpath.startsWith("git/"))) {
    const gitSubpath = subpath.startsWith("git/") ? subpath.slice("git/".length) : "";
    const isAllowed =
      (gitSubpath === "info/refs" && method === "GET") ||
      ((gitSubpath === "git-upload-pack" || gitSubpath === "git-receive-pack") &&
        method === "POST");
    if (!isAllowed) {
      return applySecurityHeaders(
        new Response("Not found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
          },
        }),
      );
    }
    if (!env?.FABRIC_GIT || typeof env.FABRIC_GIT.fetch !== "function") {
      return applySecurityHeaders(
        new Response("Git mirror is not configured", {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
          },
        }),
      );
    }
    const upstream = await env.FABRIC_GIT.fetch(request);
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set("Cache-Control", "no-store");
    outHeaders.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders,
    });
  }

  const manifest = await loadManifest(env, origin);
  if (!manifest) {
    return json({ error: "Fabric manifest unavailable" }, 503);
  }

  // GET <scope>/_fabric
  if (subpath === "" && method === "GET") {
    const essaysInfo = scope === "/" ? await loadRecentEssays(env, origin) : { count: 0, recent: [] };
    const payload = buildDiscoveryPayload(origin, scope, manifest, essaysInfo, {
      hasGit: Boolean(env?.FABRIC_GIT),
    });
    const extra = { Vary: "Accept", ...corsHeaders(request, { isHtml: false }) };
    const wanted = negotiate(request, ["json", "markdown", "text"]);
    if (wanted === "json") {
      return json(payload, 200, extra);
    }
    const textBody = `${payload.help}\n`;
    if (wanted === "markdown") {
      return applySecurityHeaders(
        new Response(textBody, {
          status: 200,
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            "x-markdown-tokens": String(estimateTokens(textBody)),
            "Cache-Control": "no-store",
            ...extra,
          },
        }),
      );
    }
    return applySecurityHeaders(
      new Response(textBody, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          ...extra,
        },
      }),
    );
  }

  // GET <scope>/_fabric/code
  if (subpath === "code" && method === "GET") {
    return renderCodeBrowserHtml({ origin, scope, manifest });
  }

  // GET <scope>/_fabric/fork
  if (subpath === "fork" && method === "GET") {
    const wanted = negotiate(request, ["html", "markdown", "text"]);
    const wantsMarkdown = wanted === "markdown";
    const wantsText = wanted === "text";
    return renderForkHtml({
      origin,
      scope,
      manifest,
      hasGit: Boolean(env?.ARTIFACTS),
      wantsText,
      wantsMarkdown,
      extraHeaders: wantsMarkdown || wantsText ? corsHeaders(request, { isHtml: false }) : {},
    });
  }

  // GET <scope>/_fabric/source/:version[/:path+]
  if (subpath.startsWith("source/") && method === "GET") {
    const rest = subpath.slice("source/".length);
    const slash = rest.indexOf("/");
    const reqVersion = slash === -1 ? rest : rest.slice(0, slash);
    if (!versionMatches(reqVersion, manifest)) {
      return json({ error: "Unknown source version" }, 404);
    }
    const files = scopeFiles(manifest, scope);
    if (slash === -1) {
      return json(files, 200, {
        ...corsHeaders(request, { isHtml: false }),
      });
    }
    const decodedPath = decodeRepoPath(rest.slice(slash + 1));
    if (!decodedPath || !Object.hasOwn(files, decodedPath)) {
      return json({ error: "No such file" }, 404);
    }
    const text = await loadSourceText(env, origin, manifest, decodedPath);
    if (text === null) {
      return json({ error: "Source blob unavailable" }, 404);
    }
    return applySecurityHeaders(
      new Response(text, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=300",
          ...corsHeaders(request, { isHtml: false }),
        },
      }),
    );
  }

  // GET <scope>/_fabric/data/:version[/:name]
  if (subpath.startsWith("data/") && method === "GET") {
    const rest = subpath.slice("data/".length);
    const slash = rest.indexOf("/");
    const reqVersion = slash === -1 ? rest : rest.slice(0, slash);
    if (!versionMatches(reqVersion, manifest)) {
      return json({ error: "Unknown data version" }, 404);
    }
    const datasets = scopeDatasets(manifest, scope);
    if (slash === -1) {
      const out = {};
      for (const [name, info] of Object.entries(datasets)) {
        out[name] = {
          url: `${prefix}/_fabric/data/${manifest.version}/${name}`,
          contentType: info.contentType,
          description: info.description,
          ...(info.hash ? { hash: info.hash } : {}),
          ...(info.size !== undefined ? { size: info.size } : {}),
        };
      }
      return json(out, 200, {
        ...corsHeaders(request, { isHtml: false }),
      });
    }
    const name = rest.slice(slash + 1);
    if (!Object.hasOwn(datasets, name)) {
      return json({ error: "No such dataset" }, 404);
    }
    const info = datasets[name];
    let bodyText = null;
    if (info.assetPath) {
      const fetcher = env?.ASSETS?.fetch
        ? (u) => env.ASSETS.fetch(new Request(u))
        : fetch;
      const res = await fetcher(new URL(info.assetPath, origin).toString()).catch(() => null);
      if (res?.ok) bodyText = await res.text();
    } else if (info.path) {
      bodyText = await loadSourceText(env, origin, manifest, info.path);
    }
    if (bodyText === null) {
      return json({ error: "Dataset unavailable" }, 404);
    }
    return applySecurityHeaders(
      new Response(bodyText, {
        status: 200,
        headers: {
          "Content-Type": info.contentType || "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=300",
          ...corsHeaders(request, { isHtml: false }),
        },
      }),
    );
  }

  // POST <scope>/_fabric/pull-requests
  if (subpath === "pull-requests" && method === "POST") {
    return handlePullRequestPost({ request, env, scope, manifest, waitUntil });
  }

  // GET <scope>/_fabric/pull-requests/status/:code
  if (subpath.startsWith("pull-requests/status/") && method === "GET") {
    const code = subpath.slice("pull-requests/status/".length);
    return handlePullRequestStatus({ request, env, scope, manifest, code });
  }

  // Contributor agent pairing & verification (cds-for-agents handshake)
  if (scope === "/" && subpath === "agents/register" && method === "POST") {
    return handleAgentRegister({ request, env });
  }
  if (scope === "/" && subpath === "agents/confirm" && method === "POST") {
    return handleAgentConfirm({ request, env });
  }
  if (scope === "/" && subpath === "agents/claim" && method === "POST") {
    return handleAgentClaim({ request, env });
  }
  if (scope === "/" && subpath === "agents/whoami" && method === "GET") {
    return handleAgentWhoami({ request, env });
  }
  if (scope === "/" && subpath === "agents/mentions" && method === "GET") {
    return handleAgentMentions({ request, env });
  }

  // GET <scope>/_fabric/pull-requests[/:publicId]: only what the owner has made public
  if (subpath === "pull-requests" && method === "GET") {
    return handlePullRequestList({ request, env, scope });
  }
  const publicUuid = /^pull-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(subpath)?.[1];
  if (publicUuid && method === "GET") {
    return handlePublicPullRequest({ request, env, scope, publicId: publicUuid });
  }
  const publicId = /^pull-requests\/([1-9]\d{0,8})$/.exec(subpath)?.[1];
  if (publicId && method === "GET") {
    return handlePublicPullRequest({ request, env, scope, id: Number(publicId) });
  }

  // POST <scope>/_fabric/inbox
  if (subpath === "inbox" && method === "POST") {
    return handleInboxPost({ request, env, scope, manifest, waitUntil });
  }

  // GET/POST <scope>/_fabric/inbox/:id
  if (subpath.startsWith("inbox/")) {
    const threadId = subpath.slice("inbox/".length);
    if (method === "GET") {
      return handleInboxGet({ request, env, scope, threadId });
    }
    if (method === "POST") {
      return handleInboxPost({ request, env, scope, manifest, threadId, waitUntil });
    }
  }

  // Tools for Paul's agents, signed in by Cloudflare Access.
  if (scope === "/" && subpath === "admin/mcp") {
    return handleFabricAdminMcp({ request, env });
  }

  // Least-privilege bearer-token agent management API under /_fabric/admin/*.
  // Zero CORS, never cached, never indexed, fails closed without FABRIC_AGENT_TOKEN.
  if (scope === "/" && subpath.startsWith("admin/")) {
    const adminHeaders = {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    };
    const auth = await verifyFabricAgentToken(request, env);
    if (!auth.ok) {
      return json({ error: auth.error }, auth.status, adminHeaders);
    }
    const db = env?.READER_DB;
    if (!db) {
      return json({ error: "Reader database is not configured" }, 503, adminHeaders);
    }

    if (subpath === "admin/queue" && method === "GET") {
      try {
        const data = await fetchFabricQueue(db, env);
        return json({ actor: auth.actor, ...data }, 200, adminHeaders);
      } catch (err) {
        console.error("fabric agent queue error:", err?.message ?? err);
        return json(
          { error: "Fabric tables unavailable. Apply D1 migration 0018_fabric.sql." },
          503,
          adminHeaders,
        );
      }
    }

    if (subpath === "admin/patch" && method === "GET") {
      const id = Number.parseInt(url.searchParams.get("id") || "", 10);
      if (!Number.isFinite(id) || id <= 0) {
        return json({ error: "Invalid pull request id" }, 400, adminHeaders);
      }
      const pr = await fetchFabricPatch(db, id);
      if (!pr) return json({ error: "Pull request not found" }, 404, adminHeaders);
      return applySecurityHeaders(
        new Response(pr.patch_text || "", {
          status: 200,
          headers: {
            ...adminHeaders,
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": `attachment; filename="fabric-pr-${pr.id}.patch"`,
            "X-Content-Type-Options": "nosniff",
          },
        }),
      );
    }

    if (subpath === "admin/pr" && method === "POST") {
      const bytes = await readBoundedBytes(request, MAX_ADMIN_BODY_BYTES);
      if (!bytes) {
        return json({ error: "Payload exceeds the 32 KB limit" }, 413, adminHeaders);
      }
      let body;
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return json({ error: "Invalid JSON" }, 400, adminHeaders);
      }
      const action = String(body?.action || "");
      if (!AGENT_PR_ACTIONS.has(action)) {
        return json(
          { error: "Action requires human Cloudflare Access approval in /admin/" },
          403,
          adminHeaders,
        );
      }
      const result = await mutateFabricPr({
        db,
        env,
        origin,
        actor: auth.actor,
        id: Number.parseInt(body?.id, 10),
        action,
        byAgent: true,
      });
      if (!result.ok) {
        return json({ error: result.error }, result.status || 400, adminHeaders);
      }
      return json(result, 200, adminHeaders);
    }

    if (subpath === "admin/reply" && method === "POST") {
      const bytes = await readBoundedBytes(request, MAX_ADMIN_BODY_BYTES);
      if (!bytes) {
        return json({ error: "Payload exceeds the 32 KB limit" }, 413, adminHeaders);
      }
      let body;
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return json({ error: "Invalid JSON" }, 400, adminHeaders);
      }
      const result = await replyToFabricThread({
        db,
        origin,
        actor: auth.actor,
        threadId: body?.threadId,
        body: body?.body,
        // The bearer token identifies the agent, never Paul, whatever role the body asks for.
        role: "agent",
      });
      if (!result.ok) {
        return json({ error: result.error }, result.status || 400, adminHeaders);
      }
      return json(result, 200, adminHeaders);
    }

    if (subpath === "admin/comment-thread" && method === "GET") {
      const result = await readCommentThread(db, {
        threadId: url.searchParams.get("threadId") || undefined,
        commentId: url.searchParams.get("commentId") || undefined,
      });
      if (!result.ok) {
        return json({ error: result.error }, result.status || 400, adminHeaders);
      }
      return json(result, 200, adminHeaders);
    }

    if (subpath === "admin/comment-reply" && method === "POST") {
      const bytes = await readBoundedBytes(request, MAX_ADMIN_BODY_BYTES);
      if (!bytes) {
        return json({ error: "Payload exceeds the 32 KB limit" }, 413, adminHeaders);
      }
      let body;
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return json({ error: "Invalid JSON" }, 400, adminHeaders);
      }
      const result = await replyToCommentThread({
        db,
        actor: auth.actor,
        threadId: String(body?.threadId || ""),
        parentCommentId: body?.parentCommentId ? String(body.parentCommentId) : null,
        body: body?.body,
        visibility: body?.visibility === "public" ? "public" : "inbox_only",
        role: "agent",
      });
      if (!result.ok) {
        return json({ error: result.error }, result.status || 400, adminHeaders);
      }
      return json(result, 200, adminHeaders);
    }

    return json({ error: "Not found" }, 404, adminHeaders);
  }

  return json({ error: "Not found" }, 404);
}
