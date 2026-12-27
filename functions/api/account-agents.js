// GET/POST /api/account-agents
// Manage contributor Fabric agents paired to the signed-in reader account.

import { getSessionUser } from "../_lib/auth.js";
import { isSameOrigin, json } from "../_lib/reader.js";
import {
  approveAgentClaimForUser,
  createAgentTokenForUser,
  issueHumanClaimCodeForUser,
} from "../_lib/fabric/agents.js";
import { UUID_RE } from "../_lib/fabric/security.js";

const NO_STORE = { "Cache-Control": "no-store" };

export async function onRequestGet({ request, env }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Accounts are not available" }, 503, NO_STORE);
  const user = await getSessionUser(request, db);
  if (!user) return json({ error: "Sign in first" }, 401, NO_STORE);

  const claimId = new URL(request.url).searchParams.get("claim") || "";
  const { results: agentRows = [] } = await db
    .prepare(
      `SELECT id, name, scopes, created_at, last_used_at
       FROM fabric_agents
       WHERE user_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`,
    )
    .bind(user.id)
    .all();

  let claim = null;
  if (UUID_RE.test(claimId)) {
    const row = await db
      .prepare(
        `SELECT id, agent_name, scopes, status, expires_at
         FROM fabric_agent_claims
         WHERE id = ?`,
      )
      .bind(claimId)
      .first();
    if (row && row.status === "pending" && row.expires_at >= Date.now()) {
      let scopes = ["inbox", "pull-requests"];
      try {
        scopes = JSON.parse(row.scopes);
      } catch {}
      claim = {
        id: row.id,
        agentName: row.agent_name,
        scopes,
        expiresAt: row.expires_at,
      };
    }
  }

  return json(
    {
      account: {
        id: user.id,
        displayName: user.display_name || "Reader",
      },
      agents: agentRows.map((r) => {
        let scopes = ["inbox", "pull-requests", "comments"];
        try {
          scopes = JSON.parse(r.scopes);
        } catch {}
        return {
          id: r.id,
          name: r.name,
          scopes,
          createdAt: r.created_at,
          lastUsedAt: r.last_used_at,
        };
      }),
      claim,
    },
    200,
    NO_STORE,
  );
}

export async function onRequestPost({ request, env }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Accounts are not available" }, 503, NO_STORE);
  if (!isSameOrigin(request)) {
    return json({ error: "Cross-origin request rejected" }, 403, NO_STORE);
  }
  const user = await getSessionUser(request, db);
  if (!user) return json({ error: "Sign in first" }, 401, NO_STORE);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400, NO_STORE);
  }
  const action = String(body?.action || "");

  if (action === "approve") {
    const out = await approveAgentClaimForUser(db, String(body?.claimId || ""), user.id);
    if (!out.ok) return json({ error: out.error }, out.status, NO_STORE);
    return json(
      { code: out.code, agentName: out.agentName, scopes: out.scopes, expiresAt: out.expiresAt },
      200,
      NO_STORE,
    );
  }

  if (action === "claim-code") {
    const out = await issueHumanClaimCodeForUser(db, user.id, body?.scopes);
    if (!out.ok) return json({ error: out.error }, out.status, NO_STORE);
    return json(
      {
        claimCode: out.claimCode,
        accountId: user.id,
        accountName: user.display_name || "Reader",
        scopes: out.scopes,
        expiresAt: out.expiresAt,
      },
      200,
      NO_STORE,
    );
  }

  if (action === "create") {
    const out = await createAgentTokenForUser(db, user.id, body?.name, body?.scopes);
    if (!out.ok) return json({ error: out.error }, out.status, NO_STORE);
    return json(
      { agentId: out.agentId, agentName: out.agentName, scopes: out.scopes, token: out.token },
      201,
      NO_STORE,
    );
  }

  if (action === "revoke") {
    const agentId = String(body?.agentId || "");
    if (!UUID_RE.test(agentId)) {
      return json({ error: "Invalid agent id" }, 400, NO_STORE);
    }
    const res = await db
      .prepare(
        "UPDATE fabric_agents SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
      )
      .bind(Date.now(), agentId, user.id)
      .run();
    if (!(res?.meta?.changes ?? 0)) {
      return json({ error: "Active agent token not found" }, 404, NO_STORE);
    }
    return json({ ok: true }, 200, NO_STORE);
  }

  return json({ error: "Unknown action" }, 400, NO_STORE);
}
