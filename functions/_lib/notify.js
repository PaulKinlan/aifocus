// Email the moderator when a reader posts a note, comment, or reply that
// either needs moderation (status = 'pending') or was auto-approved from a
// trusted account (status = 'approved', so the author knows when to reply).
// Highlights and the site author's own comments/replies do not send email.
//
// Pages Functions cannot hold a send_email binding, so the email is sent by a
// separate Worker, workers/mailer (aifocus-mailer), which holds the Cloudflare
// Email Service binding and the recipient address. This function reaches it
// through the MAILER service binding in wrangler.toml; it has no public URL
// and needs no API token.
//
// When MAILER is not bound (local dev, tests) no email is sent. A failed send
// is logged and never fails the reader's request: the comment is already
// stored and visible in /admin/.

const EXCERPT = 1200;

export function buildAnnotationEmail({ row, origin, postTitle }) {
  // Replies (PR #43) are comment rows with a parent_id.
  const kind = row.type === "note" ? "note" : row.parent_id ? "reply" : "comment";
  const who = row.author_name || "a signed-in reader";
  const where = postTitle || row.post;
  const excerpt = (row.body || "").length > EXCERPT ? `${row.body.slice(0, EXCERPT)}…` : row.body || "";
  const trustedApproved = row.status === "approved";

  const lines = [
    trustedApproved
      ? `New ${kind} published on ${where} (trusted account)`
      : `New ${kind} waiting for review on ${where}`,
    "",
    `From: ${who}`,
    `Post: ${origin}${row.post}`,
    `Safety screen: ${row.screen ?? "not run"}`,
  ];
  if (row.quote_exact) lines.push("", "Passage:", `> ${row.quote_exact}`);
  lines.push("", `${kind[0].toUpperCase()}${kind.slice(1)}:`, excerpt, "");
  if (trustedApproved) {
    lines.push(`Read and reply: ${origin}${row.post}#reader`, `Moderation: ${origin}/admin/`);
  } else {
    lines.push(`Review it: ${origin}/admin/`);
  }

  return {
    subject: trustedApproved
      ? `[aifoc.us] New ${kind} from ${who} (trusted)`
      : `[aifoc.us] New ${kind} from ${who} needs review`,
    text: lines.join("\n"),
  };
}

export const buildPendingEmail = buildAnnotationEmail;

// Sends one email to the moderator through the MAILER Worker. Returns whether
// it was accepted; never throws. timeoutMs, when given, bounds the call.
export async function sendModeratorEmail(env, { subject, text }, { timeoutMs = null } = {}) {
  const mailer = env?.MAILER;
  if (!mailer || typeof mailer.fetch !== "function") return false;
  try {
    // The hostname is ignored by a service binding; it only has to be a URL.
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, text }),
    };
    const budget = Number(timeoutMs);
    if (Number.isFinite(budget) && budget > 0 && typeof AbortSignal?.timeout === "function") {
      init.signal = AbortSignal.timeout(Math.max(1, Math.floor(budget)));
    }
    const res = await mailer.fetch("https://aifocus-mailer/send", init);
    if (!res.ok) {
      console.error("moderation email failed", res.status, (await res.text()).slice(0, 300));
      return false;
    }
    return true;
  } catch (err) {
    console.error("moderation email failed", err?.message ?? err);
    return false;
  }
}

export async function notifyAnnotation(env, { row, origin, postTitle, isAuthor = false } = {}) {
  if (isAuthor === true) return false;
  if (row?.type !== "comment" && row?.type !== "note") return false;
  if (row?.status !== "pending" && row?.status !== "approved") return false;

  return sendModeratorEmail(env, buildAnnotationEmail({ row, origin, postTitle }));
}

export async function notifyPendingAnnotation(env, { row, origin, postTitle } = {}) {
  if (row?.status !== "pending") return false;
  return notifyAnnotation(env, { row, origin, postTitle });
}
