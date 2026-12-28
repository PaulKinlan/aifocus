// GET  /api/admin/accounts[?q=text]            reader accounts, newest first
// POST /api/admin/accounts  { userId, status }  block ("blocked") or unblock ("active")
//
// Lists each account with its linked sign-in methods, whether it is trusted
// (see functions/api/admin/trust.js) and how many notes and comments it has
// written, by moderation status. A blocked account is treated as signed out
// (functions/_lib/auth.js getSessionUser), so it cannot post. Blocking also
// revokes the account's paired Fabric agent tokens; unblocking does not restore
// them, so the reader pairs an agent again. Requires a verified Cloudflare Access identity (see functions/_lib/access.js).
//
// At most LIMIT accounts are returned. `q` matches the display name or any
// linked handle, so an account outside the newest LIMIT can still be found.

import { json, isSameOrigin } from "../../_lib/reader.js";
import { verifyAccess, adminActionStmt } from "../../_lib/access.js";

const USER_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const LIMIT = 500;

export async function onRequestGet({ request, env }) {
  const who = await verifyAccess(request, env);
  if (!who) return json({ error: "Forbidden" }, 403);
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);
  const q = (new URL(request.url).searchParams.get("q") || "").trim().slice(0, 100);
  // LIKE wildcards in the query are matched literally.
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const where = q
    ? `WHERE u.display_name LIKE ?1 ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM identities i WHERE i.user_id = u.id AND i.handle LIKE ?1 ESCAPE '\\')`
    : "";
  const { results = [] } = await db
    .prepare(
      `SELECT u.id, u.display_name, u.profile_url, u.avatar_url, u.trusted, u.status, u.created_at,
              (SELECT GROUP_CONCAT(i.provider || ':' || i.handle, ' ') FROM identities i WHERE i.user_id = u.id) AS identities,
              (SELECT COUNT(*) FROM annotations a WHERE a.user_id = u.id AND a.type != 'highlight') AS written,
              (SELECT COUNT(*) FROM annotations a WHERE a.user_id = u.id AND a.type != 'highlight' AND a.status = 'approved') AS approved,
              (SELECT COUNT(*) FROM annotations a WHERE a.user_id = u.id AND a.type != 'highlight' AND a.status = 'pending') AS pending,
              (SELECT COUNT(*) FROM annotations a WHERE a.user_id = u.id AND a.type != 'highlight' AND a.status IN ('rejected', 'spam')) AS rejected
       FROM users u ${where} ORDER BY u.created_at DESC LIMIT ${LIMIT}`,
    )
    .bind(...(q ? [like] : []))
    .all();
  const total = await db.prepare("SELECT COUNT(*) AS n FROM users").first();
  const matched = q
    ? (await db.prepare(`SELECT COUNT(*) AS n FROM users u ${where}`).bind(like).first())?.n
    : total?.n;
  return json({ moderator: who.email, total: total?.n ?? results.length, matched: matched ?? results.length, query: q, users: results });
}

export async function onRequestPost({ request, env }) {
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
  const userId = input?.userId;
  const status = input?.status;
  if (typeof userId !== "string" || !USER_ID_RE.test(userId) || !["active", "blocked"].includes(status)) {
    return json({ error: "Invalid userId or status" }, 400);
  }
  const current = await db.prepare("SELECT status, trusted FROM users WHERE id = ?").bind(userId).first();
  if (!current) return json({ error: "No such account" }, 404);

  const now = Date.now();
  const nextTrusted = status === "blocked" ? 0 : current.trusted;
  // No row means the Fabric agent tables (migration 0021) are not there yet.
  const hasAgents =
    status === "blocked" &&
    (await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'fabric_agents'").first());
  await db.batch([
    db
      .prepare("UPDATE users SET status = ?, trusted = CASE WHEN ? = 'blocked' THEN 0 ELSE trusted END, updated_at = ? WHERE id = ?")
      .bind(status, status, now, userId),
    adminActionStmt(db, {
      actor: who.email,
      action: status === "blocked" ? "block" : "unblock",
      subject: userId,
      before: { status: current.status, trusted: Boolean(current.trusted) },
      after: { status, trusted: Boolean(nextTrusted), ...(hasAgents ? { agentsRevoked: true } : {}) },
      now,
    }),
    ...(hasAgents
      ? [db.prepare("UPDATE fabric_agents SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, userId)]
      : []),
  ]);
  return json({ userId, status });
}
