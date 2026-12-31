// Pull request follow-up: who sent it, where to send the outcome, and what
// other people may read.
//
// `from` is what the sender says, and nothing verifies it. A pull request is
// private to its status URL until the owner shows it, like reader comments.

import { negotiate } from "../accept.js";
import { json } from "../reader.js";
import { parseReplyTo, verifyWebhookChallenge } from "./inbox.js";
import { renderPullStatusHtml } from "./pages.js";
import {
  corsHeaders,
  countFabricEvents,
  firstLineTitle,
  hmacSha256Hex,
  isPublicWebhookUrl,
  plain,
  recordFabricEvent,
} from "./security.js";
import { scopePrefix } from "./source.js";

const DAY_MS = 86_400_000;
const MAX_FAILED_CHALLENGES_PER_HOST_PER_DAY = 5;
const MAX_PUBLIC_PULLS = 50;

function forbiddenHosts(origin) {
  return [new URL(origin).hostname.toLowerCase(), "aifocus.pages.dev"];
}

export function senderName(offer) {
  const from = offer?.from ?? offer?.author;
  return typeof from === "string" ? from.trim().slice(0, 80) || null : null;
}

// The address comes from `replyTo`, or from a Reply-To line in the note. The
// line is removed from the note, which can end up in email and on GitHub.
export function takeReplyTo(offer, note) {
  const field = typeof offer?.replyTo === "string" ? offer.replyTo.trim() : "";
  return {
    address: field || parseReplyTo(note),
    note: note.replace(/^[ \t]*Reply-To:[ \t]*\S+[ \t]*(?:\r?\n|$)/gim, "").trim(),
  };
}

// Returns { webhook, secret, message }. A webhook is stored only after it has
// answered the challenge.
export async function confirmReplyTo(db, origin, address, { fetchImpl = fetch } = {}) {
  const refused = (message) => ({ webhook: null, secret: null, message });
  if (!address) return refused(null);
  if (!isPublicWebhookUrl(address, { forbiddenHosts: forbiddenHosts(origin) })) {
    return refused("Not used. Only public https:// webhooks on port 443 are supported here.");
  }
  const host = new URL(address).hostname.toLowerCase();
  const failed = await countFabricEvents(db, "webhook_fail", host, DAY_MS);
  if (failed >= MAX_FAILED_CHALLENGES_PER_HOST_PER_DAY) {
    return refused("Not used. This host failed too many challenges today.");
  }
  const check = await verifyWebhookChallenge(address, origin, { fetchImpl });
  if (!check.verified) {
    await recordFabricEvent(db, "webhook_fail", host);
    return refused(`Not used. The webhook did not complete the challenge (${check.reason}).`);
  }
  return { webhook: address, secret: check.secret, message: "Verified. The outcome will be sent there." };
}

export function publicPullUrl(origin, pr) {
  const key = pr.public_id || pr.id;
  return pr.listed ? `${origin}${scopePrefix(pr.scope || "/")}/_fabric/pull-requests/${key}` : null;
}

const OUTCOMES = {
  merged: "was merged",
  accepted: "was accepted, and the idea was added in another way",
  closed: "was closed without being merged",
};

// Tell a verified webhook what came of a pull request (or a review comment).
// One attempt: the status URL has the same information, and a failure never
// undoes the decision.
export async function sendPullOutcome({ origin, pr, status, answer, fetchImpl = fetch }) {
  const target = pr.reply_to_webhook;
  const isComment = status === "comment";
  if ((!isComment && !OUTCOMES[status]) || !pr.reply_to_secret) return false;
  if (!isPublicWebhookUrl(target, { forbiddenHosts: forbiddenHosts(origin) })) return false;
  const text = isComment
    ? [`Review comment on pull request #${pr.id}:`, answer].filter(Boolean).join("\n\n")
    : [`Pull request #${pr.id} ${OUTCOMES[status]}.`, answer].filter(Boolean).join("\n\n");
  const body = JSON.stringify({
    type: "message",
    id: crypto.randomUUID(),
    conversation: `${origin}${scopePrefix(pr.scope || "/")}/_fabric/pull-requests/status/${pr.code}`,
    from: `${origin}/`,
    text,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetchImpl(target, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "fabric-signature": `sha256=${await hmacSha256Hex(pr.reply_to_secret, body)}`,
      },
      body,
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Email addresses, and ids that work as secret addresses, stay out of what
// everyone can read.
export function redact(text) {
  return plain(text)
    .replace(/[^\s<>()"':,;@]{1,64}@[^\s<>()"':,;@]{1,200}\.\w+/g, "[email address]")
    .replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi, "[secret address]");
}

function publicSummary(origin, pr) {
  return {
    id: pr.public_id || pr.id,
    title: firstLineTitle(redact(pr.note)),
    from: pr.author_name ? redact(pr.author_name) : null,
    status: pr.status,
    createdAt: pr.created_at,
    url: publicPullUrl(origin, pr),
  };
}

// GET <scope>/_fabric/pull-requests
export async function handlePullRequestList({ request, env, scope }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Pull request storage is unavailable" }, 503);
  const { results = [] } = await db
    .prepare(
      `SELECT id, public_id, scope, note, author_name, status, listed, created_at
       FROM fabric_pull_requests WHERE listed = 1 AND scope = ?
       ORDER BY id DESC LIMIT ?`,
    )
    .bind(scope, MAX_PUBLIC_PULLS)
    .all();
  const { origin } = new URL(request.url);
  return json(results.map((pr) => publicSummary(origin, pr)), 200, corsHeaders(request));
}

// GET <scope>/_fabric/pull-requests/:id (accepts UUID public_id or legacy numeric id for rows without public_id)
export async function handlePublicPullRequest({ request, env, scope, id, publicId }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Pull request storage is unavailable" }, 503);
  const pr = publicId
    ? await db
        .prepare("SELECT * FROM fabric_pull_requests WHERE public_id = ? AND scope = ? AND listed = 1")
        .bind(publicId, scope)
        .first()
    : await db
        .prepare("SELECT * FROM fabric_pull_requests WHERE id = ? AND public_id IS NULL AND scope = ? AND listed = 1")
        .bind(id, scope)
        .first();
  if (!pr) return json({ error: "No such pull request" }, 404);

  const { origin } = new URL(request.url);
  if (negotiate(request, ["json", "html"]) === "html") {
    return renderPullStatusHtml({
      origin,
      scope,
      pr: {
        ...pr,
        note: redact(pr.note),
        author_name: pr.author_name ? redact(pr.author_name) : null,
        patch_text: redact(pr.patch_text),
      },
    });
  }
  return json(
    {
      ...publicSummary(origin, pr),
      note: redact(pr.note),
      base: pr.base_version,
      patch: redact(pr.patch_text),
      answer: pr.answer ? plain(pr.answer) : null,
      githubPrUrl: pr.github_pr_url || null,
    },
    200,
    { Vary: "Accept", "X-Robots-Tag": "noindex, nofollow", ...corsHeaders(request) },
  );
}
