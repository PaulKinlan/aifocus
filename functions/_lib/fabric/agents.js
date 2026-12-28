// Contributor agent pairing & bearer auth (cds-for-agents two-half handshake).
// Links an external agent to a signed-in aifoc.us reader account (GitHub/Bluesky/X)
// via revocable SHA-256-hashed `aif_agent_...` tokens. Distinct from owner admin auth.

import { hashIp, json, normalizePostPath, UNKNOWN_IP_BUCKET } from "../reader.js";
import { reserveFabricSlot, sha256Hex, UUID_RE } from "./security.js";
import { normalizeAgentHandle, parseAgentMentions } from "./comments.js";

const ALLOWED_SCOPES = new Set(["inbox", "pull-requests", "comments"]);
const DEFAULT_SCOPES = ["inbox", "pull-requests", "comments"];
const CLAIM_TTL_MS = 15 * 60_000;
const APPROVED_TTL_MS = 10 * 60_000;
const REGISTER_PER_DAY = 20;
const CONFIRM_PER_DAY = 40;
const MAX_AGENTS_PER_USER = 20;
const TOKEN_PREFIX = "aif_agent_";
const NO_STORE = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export function normalizeAgentName(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\p{C}]/gu, "").trim().slice(0, 48);
}

export function normalizeScopes(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_SCOPES];
  const valid = [...new Set(raw.map((s) => String(s)).filter((s) => ALLOWED_SCOPES.has(s)))];
  return valid.length ? valid : [...DEFAULT_SCOPES];
}

export function generateConfirmCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `CONF-${hex}`;
}

export function generateHumanClaimCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `AIF-${hex}`;
}

export function generateAgentToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${TOKEN_PREFIX}${hex}`;
}

// Unrevoked agents of the account that owns claim `c`.
const ACTIVE_AGENT_COUNT =
  "(SELECT COUNT(*) FROM fabric_agents a WHERE a.user_id = c.user_id AND a.revoked_at IS NULL)";

const changedRows = (result) => result?.meta?.changes ?? result?.changes ?? 0;

// Why a claim was not turned into an agent: it was spent by another request, or
// the account is at its cap. At the cap the claim stays usable until it expires.
async function claimRefused(db, claimId, openStatus) {
  const claim = await db.prepare("SELECT status FROM fabric_agent_claims WHERE id = ?").bind(claimId).first();
  return claim?.status === openStatus
    ? json(
        { error: `Could not pair: the account may already have ${MAX_AGENTS_PER_USER} active agents. Ask your human to revoke one on /account/.` },
        409,
        NO_STORE,
      )
    : json({ error: "That code was already used." }, 409, NO_STORE);
}

async function readJsonBody(request, maxBytes = 4096) {
  const cl = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function primaryIdentityForUser(db, userId) {
  return db
    .prepare(
      `SELECT provider, handle, profile_url
       FROM identities
       WHERE user_id = ?
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first();
}

export async function loadVerifiedAuthorsMap(db, userIds) {
  const unique = [...new Set(userIds.filter((id) => id !== null && id !== undefined))];
  const map = new Map();
  if (!db || unique.length === 0) return map;
  const placeholders = unique.map(() => "?").join(",");
  const [usersRes, idsRes] = await db.batch([
    db
      .prepare(`SELECT id, display_name, trusted FROM users WHERE id IN (${placeholders})`)
      .bind(...unique),
    db
      .prepare(
        `SELECT user_id, provider, handle, profile_url
         FROM identities
         WHERE user_id IN (${placeholders})
         ORDER BY created_at ASC`,
      )
      .bind(...unique),
  ]);
  const firstId = new Map();
  for (const row of idsRes?.results ?? []) {
    if (!firstId.has(row.user_id)) firstId.set(row.user_id, row);
  }
  for (const u of usersRes?.results ?? []) {
    const ident = firstId.get(u.id);
    map.set(u.id, {
      userId: u.id,
      displayName: u.display_name || ident?.handle || "Reader",
      trusted: Boolean(u.trusted),
      provider: ident?.provider || null,
      handle: ident?.handle || null,
      profileUrl: ident?.profile_url || null,
    });
  }
  return map;
}

export async function resolveContributorAgent(request, db) {
  if (!db) return null;
  const auth = request?.headers?.get("Authorization") || "";
  const match = /^Bearer\s+(aif_agent_[0-9a-f]{64})$/.exec(auth.trim());
  if (!match) return null;
  const tokenHash = await sha256Hex(match[1]);
  const row = await db
    .prepare(
      `SELECT fa.id AS agent_id, fa.name AS agent_name, fa.scopes, fa.user_id,
              u.display_name, u.trusted
       FROM fabric_agents fa
       JOIN users u ON u.id = fa.user_id
       WHERE fa.token_hash = ? AND fa.revoked_at IS NULL AND u.status = 'active'`,
    )
    .bind(tokenHash)
    .first();
  if (!row) return null;
  let scopes = ["inbox", "pull-requests"];
  try {
    const parsed = JSON.parse(row.scopes);
    if (Array.isArray(parsed)) scopes = parsed;
  } catch {}
  const ident = await primaryIdentityForUser(db, row.user_id).catch(() => null);
  await db
    .prepare("UPDATE fabric_agents SET last_used_at = ? WHERE id = ?")
    .bind(Date.now(), row.agent_id)
    .run()
    .catch(() => {});
  return {
    agentId: row.agent_id,
    agentName: row.agent_name,
    scopes,
    userId: row.user_id,
    displayName: row.display_name || ident?.handle || "Reader",
    trusted: Boolean(row.trusted),
    provider: ident?.provider || null,
    handle: ident?.handle || null,
    profileUrl: ident?.profile_url || null,
  };
}

// POST /_fabric/agents/register
export async function handleAgentRegister({ request, env }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Agent pairing is unavailable" }, 503, NO_STORE);
  let ipHash = UNKNOWN_IP_BUCKET;
  try {
    ipHash = (await hashIp(db, request.headers.get("CF-Connecting-IP"))) ?? UNKNOWN_IP_BUCKET;
  } catch {
    return json({ error: "Agent pairing is unavailable" }, 503, NO_STORE);
  }
  const slot = await reserveFabricSlot(db, "agent_reg", ipHash, REGISTER_PER_DAY, 86_400_000);
  if (!slot.ok) {
    return json(
      { error: "Daily agent pairing limit reached. Try again tomorrow." },
      slot.reason === "limited" ? 429 : 503,
      NO_STORE,
    );
  }
  const body = await readJsonBody(request);
  const name = normalizeAgentName(body?.name);
  if (name.length < 2) {
    return json({ error: "Provide an agent `name` between 2 and 48 characters." }, 400, NO_STORE);
  }
  const scopes = normalizeScopes(body?.scopes);
  const now = Date.now();
  const expiresAt = now + CLAIM_TTL_MS;
  const agentId = crypto.randomUUID();
  await db
    .prepare("DELETE FROM fabric_agent_claims WHERE expires_at < ?")
    .bind(now)
    .run()
    .catch(() => {});
  await db
    .prepare(
      `INSERT INTO fabric_agent_claims (id, agent_name, scopes, user_id, confirm_code_hash, status, created_at, expires_at)
       VALUES (?, ?, ?, NULL, NULL, 'pending', ?, ?)`,
    )
    .bind(agentId, name, JSON.stringify(scopes), now, expiresAt)
    .run();

  const { origin } = new URL(request.url);
  return json(
    {
      agentId,
      agentName: name,
      scopes,
      status: "pending",
      verifyUrl: `${origin}/account/?claim=${agentId}`,
      confirmUrl: `${origin}/_fabric/agents/confirm`,
      expiresAt,
      how: "Send verifyUrl to your human. Once they sign in and approve it, they receive a CONF-XXXXXX code to relay back. POST {agentId, code} to confirmUrl.",
    },
    201,
    NO_STORE,
  );
}

// POST /_fabric/agents/confirm
export async function handleAgentConfirm({ request, env }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Agent pairing is unavailable" }, 503, NO_STORE);
  let ipHash = UNKNOWN_IP_BUCKET;
  try {
    ipHash = (await hashIp(db, request.headers.get("CF-Connecting-IP"))) ?? UNKNOWN_IP_BUCKET;
  } catch {
    return json({ error: "Agent pairing is unavailable" }, 503, NO_STORE);
  }
  const slot = await reserveFabricSlot(db, "agent_confirm", ipHash, CONFIRM_PER_DAY, 86_400_000);
  if (!slot.ok) {
    return json(
      { error: "Daily agent confirmation limit reached." },
      slot.reason === "limited" ? 429 : 503,
      NO_STORE,
    );
  }
  const body = await readJsonBody(request);
  const claimId = typeof body?.agentId === "string" ? body.agentId.trim() : "";
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!UUID_RE.test(claimId) || !/^CONF-[0-9A-F]{6}$/.test(code)) {
    return json({ error: "Provide a valid `agentId` and `CONF-XXXXXX` code." }, 400, NO_STORE);
  }
  const now = Date.now();
  const claim = await db
    .prepare("SELECT * FROM fabric_agent_claims WHERE id = ?")
    .bind(claimId)
    .first();
  if (!claim || claim.expires_at < now) {
    return json({ error: "Pairing request expired or not found." }, 404, NO_STORE);
  }
  if (claim.status !== "approved" || !claim.user_id || !claim.confirm_code_hash) {
    return json({ error: "Ask your human to approve the pairing link first." }, 403, NO_STORE);
  }
  const codeHash = await sha256Hex(code);
  if (codeHash !== claim.confirm_code_hash) {
    return json({ error: "Confirmation code does not match." }, 403, NO_STORE);
  }
  const user = await db
    .prepare("SELECT id, display_name, trusted FROM users WHERE id = ? AND status = 'active'")
    .bind(claim.user_id)
    .first();
  if (!user) {
    return json({ error: "Linked account no longer exists." }, 404, NO_STORE);
  }
  const ident = await primaryIdentityForUser(db, user.id).catch(() => null);
  const agentId = crypto.randomUUID();
  const token = generateAgentToken();
  const tokenHash = await sha256Hex(token);
  // One transaction: the insert happens only while the claim is still approved,
  // the account is active and it is under the agent cap, and the claim is spent
  // only if this insert won. Concurrent confirms of one approval mint one token.
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO fabric_agents (id, user_id, name, token_hash, scopes, created_at, last_used_at, revoked_at)
         SELECT ?1, c.user_id, c.agent_name, ?2, c.scopes, ?3, NULL, NULL
         FROM fabric_agent_claims c
         JOIN users u ON u.id = c.user_id AND u.status = 'active'
         WHERE c.id = ?4 AND c.status = 'approved' AND c.confirm_code_hash = ?5
           AND ${ACTIVE_AGENT_COUNT} < ${MAX_AGENTS_PER_USER}`,
      )
      .bind(agentId, tokenHash, now, claimId, codeHash),
    db
      .prepare(
        `UPDATE fabric_agent_claims SET status = 'claimed', confirm_code_hash = NULL
         WHERE id = ?1 AND EXISTS (SELECT 1 FROM fabric_agents WHERE id = ?2)`,
      )
      .bind(claimId, agentId),
  ]);
  if (!changedRows(inserted)) return claimRefused(db, claimId, "approved");
  let scopes = ["inbox", "pull-requests"];
  try {
    scopes = JSON.parse(claim.scopes);
  } catch {}
  return json(
    {
      agentId,
      agentName: claim.agent_name,
      scopes,
      token,
      account: {
        id: user.id,
        displayName: user.display_name || ident?.handle || "Reader",
        handle: ident?.handle || null,
        provider: ident?.provider || null,
        trusted: Boolean(user.trusted),
      },
    },
    200,
    NO_STORE,
  );
}

// POST /_fabric/agents/claim
export async function handleAgentClaim({ request, env }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Agent pairing is unavailable" }, 503, NO_STORE);
  let ipHash = UNKNOWN_IP_BUCKET;
  try {
    ipHash = (await hashIp(db, request.headers.get("CF-Connecting-IP"))) ?? UNKNOWN_IP_BUCKET;
  } catch {
    return json({ error: "Agent pairing is unavailable" }, 503, NO_STORE);
  }
  const slot = await reserveFabricSlot(db, "agent_confirm", ipHash, CONFIRM_PER_DAY, 86_400_000);
  if (!slot.ok) {
    return json(
      { error: "Daily agent claim limit reached." },
      slot.reason === "limited" ? 429 : 503,
      NO_STORE,
    );
  }
  const body = await readJsonBody(request);
  const claimCode = typeof body?.claimCode === "string" ? body.claimCode.trim().toUpperCase() : "";
  const name = normalizeAgentName(body?.name);
  if (!/^AIF-[0-9A-F]{16}$/.test(claimCode)) {
    return json({ error: "Provide a valid `AIF-...` claim code." }, 400, NO_STORE);
  }
  if (name.length < 2) {
    return json({ error: "Provide an agent `name` between 2 and 48 characters." }, 400, NO_STORE);
  }
  const now = Date.now();
  const codeHash = await sha256Hex(claimCode);
  const claim = await db
    .prepare(
      "SELECT * FROM fabric_agent_claims WHERE confirm_code_hash = ? AND status = 'human_issued'",
    )
    .bind(codeHash)
    .first();
  if (!claim || claim.expires_at < now || !claim.user_id) {
    return json({ error: "That claim code is invalid or expired." }, 404, NO_STORE);
  }
  const user = await db
    .prepare("SELECT id, display_name, trusted FROM users WHERE id = ? AND status = 'active'")
    .bind(claim.user_id)
    .first();
  if (!user) {
    return json({ error: "Linked account no longer exists." }, 404, NO_STORE);
  }
  const ident = await primaryIdentityForUser(db, user.id).catch(() => null);
  const agentId = crypto.randomUUID();
  const token = generateAgentToken();
  const tokenHash = await sha256Hex(token);
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO fabric_agents (id, user_id, name, token_hash, scopes, created_at, last_used_at, revoked_at)
         SELECT ?1, c.user_id, ?2, ?3, c.scopes, ?4, NULL, NULL
         FROM fabric_agent_claims c
         JOIN users u ON u.id = c.user_id AND u.status = 'active'
         WHERE c.id = ?5 AND c.status = 'human_issued'
           AND ${ACTIVE_AGENT_COUNT} < ${MAX_AGENTS_PER_USER}`,
      )
      .bind(agentId, name, tokenHash, now, claim.id),
    db
      .prepare(
        `UPDATE fabric_agent_claims SET status = 'claimed', confirm_code_hash = NULL, agent_name = ?1
         WHERE id = ?2 AND EXISTS (SELECT 1 FROM fabric_agents WHERE id = ?3)`,
      )
      .bind(name, claim.id, agentId),
  ]);
  if (!changedRows(inserted)) return claimRefused(db, claim.id, "human_issued");
  let scopes = [...DEFAULT_SCOPES];
  try {
    scopes = JSON.parse(claim.scopes);
  } catch {}
  return json(
    {
      agentId,
      agentName: name,
      scopes,
      token,
      account: {
        id: user.id,
        displayName: user.display_name || ident?.handle || "Reader",
        handle: ident?.handle || null,
        provider: ident?.provider || null,
        trusted: Boolean(user.trusted),
      },
    },
    200,
    NO_STORE,
  );
}

// GET /_fabric/agents/whoami
export async function handleAgentWhoami({ request, env }) {
  const db = env?.READER_DB;
  const agent = await resolveContributorAgent(request, db);
  if (!agent) {
    return json({ error: "Unauthorized" }, 401, NO_STORE);
  }
  return json(
    {
      agentId: agent.agentId,
      agentName: agent.agentName,
      scopes: agent.scopes,
      account: {
        id: agent.userId,
        displayName: agent.displayName,
        handle: agent.handle,
        provider: agent.provider,
        trusted: agent.trusted,
      },
    },
    200,
    NO_STORE,
  );
}

// GET /_fabric/agents/mentions[?post=/slug/&limit=25]
export async function handleAgentMentions({ request, env }) {
  const db = env?.READER_DB;
  const agent = await resolveContributorAgent(request, db);
  if (!agent) {
    return json({ error: "Unauthorized" }, 401, NO_STORE);
  }
  const url = new URL(request.url);
  const rawPost = url.searchParams.get("post");
  const postFilter = rawPost ? normalizePostPath(rawPost) : null;
  if (rawPost && !postFilter) {
    return json({ error: "Invalid post path" }, 400, NO_STORE);
  }
  const limitRaw = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.floor(limitRaw)), 50) : 25;
  const handle = normalizeAgentHandle(agent.agentName);
  const origin = url.origin;

  const stmt = postFilter
    ? db
        .prepare(
          `SELECT id, parent_id, post, type, quote_exact, body, status, created_at
           FROM annotations
           WHERE user_id = ? AND type != 'highlight' AND status IN ('approved', 'pending') AND post = ?
           ORDER BY created_at DESC
           LIMIT 100`,
        )
        .bind(agent.userId, postFilter)
    : db
        .prepare(
          `SELECT id, parent_id, post, type, quote_exact, body, status, created_at
           FROM annotations
           WHERE user_id = ? AND type != 'highlight' AND status IN ('approved', 'pending')
           ORDER BY created_at DESC
           LIMIT 100`,
        )
        .bind(agent.userId);

  const { results = [] } = await stmt.all();
  const selfAgent = [{ id: agent.agentId, name: agent.agentName, handle }];
  const mentions = [];
  for (const row of results) {
    const parsed = parseAgentMentions(row.body || "", { userAgents: selfAgent });
    if (parsed.mentionedUserAgents.length === 0) continue;
    mentions.push({
      commentId: row.id,
      parentId: row.parent_id ?? null,
      post: row.post,
      postUrl: `${origin}${row.post}`,
      type: row.type,
      quote: row.quote_exact || null,
      body: row.body || "",
      status: row.status,
      createdAt: row.created_at,
      replyEndpoint: "/api/reader/annotations",
    });
    if (mentions.length >= limit) break;
  }

  return json(
    {
      agent: {
        id: agent.agentId,
        name: agent.agentName,
        handle,
        scopes: agent.scopes,
      },
      mentions,
    },
    200,
    NO_STORE,
  );
}

export async function issueHumanClaimCodeForUser(db, userId, rawScopes) {
  const scopes = normalizeScopes(rawScopes);
  const claimCode = generateHumanClaimCode();
  const codeHash = await sha256Hex(claimCode);
  const now = Date.now();
  const expiresAt = now + CLAIM_TTL_MS;
  const id = crypto.randomUUID();
  await db
    .prepare("DELETE FROM fabric_agent_claims WHERE expires_at < ?")
    .bind(now)
    .run()
    .catch(() => {});
  await db
    .prepare(
      `INSERT INTO fabric_agent_claims (id, agent_name, scopes, user_id, confirm_code_hash, status, created_at, expires_at)
       VALUES (?, '', ?, ?, ?, 'human_issued', ?, ?)`,
    )
    .bind(id, JSON.stringify(scopes), userId, codeHash, now, expiresAt)
    .run();
  return { ok: true, claimCode, scopes, expiresAt };
}

export async function approveAgentClaimForUser(db, claimId, userId) {
  if (!UUID_RE.test(claimId || "")) {
    return { ok: false, status: 404, error: "Pairing request not found." };
  }
  const now = Date.now();
  const claim = await db
    .prepare("SELECT * FROM fabric_agent_claims WHERE id = ?")
    .bind(claimId)
    .first();
  if (!claim || claim.expires_at < now) {
    return { ok: false, status: 404, error: "Pairing request expired or not found." };
  }
  if (claim.status !== "pending") {
    return { ok: false, status: 409, error: "Pairing request was already used." };
  }
  const code = generateConfirmCode();
  const codeHash = await sha256Hex(code);
  const expiresAt = now + APPROVED_TTL_MS;
  const approved = await db
    .prepare(
      `UPDATE fabric_agent_claims
       SET user_id = ?, confirm_code_hash = ?, status = 'approved', expires_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(userId, codeHash, expiresAt, claimId)
    .run();
  if (!changedRows(approved)) {
    return { ok: false, status: 409, error: "Pairing request was already used." };
  }
  let scopes = ["inbox", "pull-requests"];
  try {
    scopes = JSON.parse(claim.scopes);
  } catch {}
  return { ok: true, code, agentName: claim.agent_name, scopes, expiresAt };
}

export async function createAgentTokenForUser(db, userId, rawName, rawScopes) {
  const name = normalizeAgentName(rawName);
  if (name.length < 2) {
    return { ok: false, status: 400, error: "Give the agent a name between 2 and 48 characters." };
  }
  const scopes = normalizeScopes(rawScopes);
  const agentId = crypto.randomUUID();
  const token = generateAgentToken();
  const tokenHash = await sha256Hex(token);
  const inserted = await db
    .prepare(
      `INSERT INTO fabric_agents (id, user_id, name, token_hash, scopes, created_at, last_used_at, revoked_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL
       WHERE (SELECT COUNT(*) FROM fabric_agents WHERE user_id = ?2 AND revoked_at IS NULL) < ${MAX_AGENTS_PER_USER}`,
    )
    .bind(agentId, userId, name, tokenHash, JSON.stringify(scopes), Date.now())
    .run();
  if (!changedRows(inserted)) {
    return { ok: false, status: 400, error: `Maximum of ${MAX_AGENTS_PER_USER} active agent tokens.` };
  }
  return { ok: true, agentId, agentName: name, scopes, token };
}
