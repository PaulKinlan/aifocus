// POST /api/admin/moderate  { ids: [<id>...], status: "approved"|"rejected"|"spam"|"pending" }
//
// Sets the moderation status of notes and comments. Requires a verified
// Cloudflare Access identity (see functions/_lib/access.js).

import { json, isSameOrigin, MODERATION_STATUSES } from "../../_lib/reader.js";
import { verifyAccess, adminActionStmt } from "../../_lib/access.js";
import { invalidateMarginNotesCache } from "../../_lib/margin-notes-cache.js";
import { parseAgentMentions, syncAnnotationToInboxAndWakeAgent } from "../../_lib/fabric/comments.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  const waitUntil =
    typeof context.waitUntil === "function" ? (work) => context.waitUntil(work) : undefined;
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  if (!isSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const ids = Array.isArray(input?.ids) ? input.ids.filter((id) => /^[0-9a-f]{32}$/.test(id)) : [];
  const status = input?.status;
  if (ids.length === 0 || ids.length > 100 || !MODERATION_STATUSES.includes(status)) {
    return json({ error: "Invalid ids or status" }, 400);
  }

  const now = Date.now();
  const stmt = db.prepare(
    "UPDATE annotations SET status = ?, moderated_at = ?, moderated_by = ? WHERE id = ? AND type != 'highlight'",
  );
  const results = await db.batch(ids.map((id) => stmt.bind(status, now, who.email, id)));
  const updated = results.reduce((n, r) => n + (r?.meta?.changes ?? 0), 0);

  const origin = new URL(request.url).origin;
  if (updated > 0) {
    try {
      const placeholders = ids.map(() => "?").join(", ");
      const { results: notePosts = [] } = await db
        .prepare(`SELECT DISTINCT post FROM annotations WHERE id IN (${placeholders}) AND type = 'note'`)
        .bind(...ids)
        .all();
      for (const r of notePosts) {
        if (r?.post) await invalidateMarginNotesCache(r.post, { origin, waitUntil });
      }
    } catch {
      // Cache invalidation is best-effort and must never fail moderation.
    }
  }

  // Approving does not trust the writer; accounts are trusted only through
  // /api/admin/trust. Marking a note or comment as spam does remove its
  // account's trust, so later ones wait in the queue again.
  if (status === "spam") {
    const placeholders = ids.map(() => "?").join(", ");
    const { results: trustedAuthors = [] } = await db
      .prepare(
        `SELECT DISTINCT u.id FROM users u
         JOIN annotations a ON a.user_id = u.id
         WHERE a.id IN (${placeholders}) AND a.type != 'highlight' AND u.trusted = 1`,
      )
      .bind(...ids)
      .all();

    const untrust = db.prepare(
      `UPDATE users SET trusted = 0, updated_at = ?
       WHERE id = (SELECT user_id FROM annotations WHERE id = ? AND type != 'highlight' AND user_id IS NOT NULL)`,
    );
    const batch = ids.map((id) => untrust.bind(now, id));
    for (const u of trustedAuthors) {
      batch.push(
        adminActionStmt(db, {
          actor: who.email,
          action: "untrust",
          subject: u.id,
          before: { trusted: true },
          after: { trusted: false },
          now,
        }),
      );
    }
    await db.batch(batch);
  }

  let agentWoken = 0;
  if (status === "approved" && ids.length > 0) {
    const placeholders = ids.map(() => "?").join(", ");
    const { results: rows = [] } = await db
      .prepare(
        `SELECT a.*, u.trusted AS user_trusted
         FROM annotations a
         LEFT JOIN users u ON u.id = a.user_id
         WHERE a.id IN (${placeholders}) AND a.type != 'highlight'`,
      )
      .bind(...ids)
      .all();
    for (const row of rows) {
      const mentions = parseAgentMentions(row.body || "");
      if (input?.askAgent !== true && !mentions.mentionedSiteAgent) continue;
      try {
        const out = await syncAnnotationToInboxAndWakeAgent({
          db,
          env,
          origin,
          row,
          isAuthor: false,
          isTrusted: Boolean(row.user_trusted),
          event: "approved",
          forceWake: true,
          mentions,
          waitUntil,
        });
        if (out.woke) agentWoken++;
      } catch (err) {
        console.warn("fabric comment wake failed:", err?.message ?? err);
      }
    }
    if (input?.askAgent === true || agentWoken > 0) {
      return json({ status, updated, agentWoken });
    }
  }

  return json({ status, updated });
}
