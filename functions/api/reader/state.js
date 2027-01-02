// GET /api/reader/state?post=/slug/
//
// Everything the post page needs to render reader features: reaction counts,
// the reader's own reactions, approved highlights grouped by passage, and
// notes and comments. Approved rows are visible to everyone; the reader's own
// rows are included whatever their moderation status.
//
// Comments come back as a tree: each comment has a `replies` array of the
// same shape. A reply is included only when the comment it answers is
// included, so a rejected or deleted comment hides the replies under it.

import {
  REACTION_KINDS,
  REACTION_PEOPLE_COUNT,
  json,
  readCookie,
  READER_COOKIE,
  normalizePostPath,
  looseText,
  publicAnnotation,
  hashIp,
  reserveReadEvent,
} from "../../_lib/reader.js";
import { getSessionUser, publicUser } from "../../_lib/auth.js";
import { configuredProviders } from "../../_lib/providers/index.js";
import { siteAuthorUsersStmt } from "../../_lib/site-author.js";
import { normalizeAgentHandle, SITE_AGENT_HANDLE } from "../../_lib/fabric/comments.js";

export async function onRequestGet({ request, env }) {
  const db = env?.READER_DB;
  if (!db) return json({ error: "Reader features are not configured" }, 503);

  const url = new URL(request.url);
  // Validate before spending anything: a junk post path must not consume the
  // caller's read budget.
  const post = normalizePostPath(url.searchParams.get("post"));
  if (!post) return json({ error: "Missing or invalid post" }, 400);

  // Every post page view lands here, and the batch below is three D1 queries
  // with a 500-row annotations join, so an anonymous caller looping one slug
  // used to drive it without limit. Reserve the read budget first, then do the
  // work (aifocus-0cz).
  let ipHash = null;
  try {
    ipHash = await hashIp(db, request.headers.get("CF-Connecting-IP"));
  } catch (err) {
    console.error("reader state: ip hash failed, using the shared bucket", err?.message || err);
  }
  const budget = await reserveReadEvent(db, ipHash);
  if (budget === "limited") {
    return json({ error: "Too many reader requests. Please try again later." }, 429);
  }
  if (budget === "error") {
    return json({ error: "Reader state is unavailable. Please try again later." }, 503);
  }

  const cookie = readCookie(request, READER_COOKIE);
  const reader = cookie && /^[0-9a-f]{32}$/.test(cookie) ? cookie : null;
  const user = await getSessionUser(request, db);

  const authorsStmt = siteAuthorUsersStmt(env, db);
  const [counts, mine, rows, authors] = await db.batch([
    db.prepare(`SELECT kind, ${REACTION_PEOPLE_COUNT} AS n FROM reactions WHERE post = ? GROUP BY kind`).bind(post),
    db
      .prepare(
        `SELECT DISTINCT kind FROM reactions
         WHERE post = ? AND (reader = ? OR (user_id IS NOT NULL AND user_id = ?))`,
      )
      .bind(post, reader ?? "", user?.id ?? ""),
    db
      .prepare(
        `SELECT annotations.*,
                CASE WHEN annotations.reader LIKE 'agent:%' THEN annotations.author_name ELSE users.display_name END AS user_display_name,
                users.avatar_url AS user_avatar_url,
                users.profile_url AS user_profile_url
         FROM annotations LEFT JOIN users ON users.id = annotations.user_id
         WHERE annotations.post = ?1
           AND (annotations.status = 'approved' OR annotations.reader = ?2
                OR (annotations.user_id IS NOT NULL AND annotations.user_id = ?3))
         ORDER BY annotations.created_at ASC
         LIMIT 500`,
      )
      .bind(post, reader ?? "", user?.id ?? ""),
    ...(authorsStmt ? [authorsStmt] : []),
  ]);
  const authorIds = new Set((authors?.results ?? []).map((r) => r.user_id));

  const reactions = Object.fromEntries(REACTION_KINDS.map((k) => [k, 0]));
  for (const row of counts.results ?? []) {
    if (row.kind in reactions) reactions[row.kind] = row.n;
  }

  // Group approved quotes (highlights and notes) by passage so the page can
  // shade a passage by how many readers marked it. `count` is the number of
  // distinct people (account, or reader cookie when signed out) with an
  // approved highlight or note on the passage, so one person who both
  // highlights and annotates a passage counts once.
  //
  // `people` lists those people as small numbers that are only meaningful
  // inside this response. The page merges overlapping passages into one run
  // and needs to count each person once across them; it never needs, and
  // never gets, the reader ids or account ids themselves.
  const passages = new Map();
  const personNumbers = new Map();
  const personNumber = (row) => {
    const key = row.user_id ? `u:${row.user_id}` : `r:${row.reader}`;
    if (!personNumbers.has(key)) personNumbers.set(key, personNumbers.size + 1);
    return personNumbers.get(key);
  };
  const viewerIsAuthor = user !== null && authorIds.has(user.id);
  const notes = [];
  const commentRows = [];
  for (const row of rows.results ?? []) {
    row.is_site_author = row.user_id !== null && authorIds.has(row.user_id);
    const isMine = (reader !== null && row.reader === reader) || (user !== null && row.user_id === user.id);
    const isResolved = Boolean(row.resolved_at);
    if (row.quote_exact && !isResolved && (row.status === "approved" || isMine)) {
      const key = looseText(row.quote_exact);
      const entry = passages.get(key) ?? {
        exact: row.quote_exact,
        prefix: row.quote_prefix || "",
        suffix: row.quote_suffix || "",
        people: new Set(),
        mine: false,
      };
      if (row.status === "approved") entry.people.add(personNumber(row));
      if (isMine) entry.mine = true;
      passages.set(key, entry);
    }
    const canResolve = Boolean(
      user && !row.parent_id && (row.type === "note" || row.type === "comment") && (viewerIsAuthor || isMine),
    );
    if (row.type === "note") notes.push(publicAnnotation(row, { mine: isMine, canResolve }));
    if (row.type === "comment") commentRows.push(publicAnnotation(row, { mine: isMine, canResolve }));
  }

  // Build the reply tree across both inline notes and top-level comments. A
  // reply whose parent is not in this payload (hidden by moderation, or
  // deleted) is never reachable from a note or top-level comment, so it and
  // everything under it drop out.
  const byId = new Map(
    [...notes, ...commentRows].map((item) => [item.id, Object.assign(item, { replies: [] })]),
  );
  const comments = [];
  for (const comment of commentRows) {
    if (!comment.parentId) comments.push(comment);
    else byId.get(comment.parentId)?.replies.push(comment);
  }

  // A signed-out request with no reader cookie gets the same payload for every
  // visitor of a post, so it may be reused briefly in the reader's own browser
  // (aifocus-0cz: one page view should not be one D1 batch on every reload).
  // It must not be instruction-to-store at a SHARED cache: Cloudflare's edge
  // keys this path on the URL and ignores Vary (aifocus-6p52), so s-maxage
  // would serve a stored anonymous body - viewer: null, reactions and notes
  // absent - to signed-in readers for its whole TTL the moment any Cache Rule
  // covers /api/*. `private` forbids shared storage by contract instead of
  // relying on the edge's default behaviour, and keeps the browser-side
  // reuse. Anything tied to a reader session is personal and is never stored
  // anywhere.
  const anonymous = reader === null && user === null;
  const cacheHeaders = anonymous
    ? { "Cache-Control": "private, max-age=60", Vary: "Cookie" }
    : { "Cache-Control": "no-store", Vary: "Cookie" };

  let userAgents = [];
  if (user) {
    try {
      const agentsRes = await db
        .prepare(
          `SELECT id, name, scopes FROM fabric_agents
           WHERE user_id = ? AND revoked_at IS NULL
           ORDER BY created_at DESC
           LIMIT 20`,
        )
        .bind(user.id)
        .all();
      userAgents = (agentsRes?.results ?? [])
        .map((a) => {
          let scopes = ["inbox", "pull-requests", "comments"];
          try {
            const parsed = JSON.parse(a.scopes);
            if (Array.isArray(parsed)) scopes = parsed;
          } catch {}
          return {
            id: a.id,
            name: a.name,
            handle: normalizeAgentHandle(a.name),
            scopes,
          };
        })
        .filter((a) => a.handle);
    } catch (err) {
      if (!/no such table:\s*fabric_agents/i.test(String(err?.message || err))) throw err;
    }
  }

  return json({
    post,
    reactions,
    myReactions: (mine.results ?? []).map((r) => r.kind),
    highlights: [...passages.values()].map(({ people, ...entry }) => ({
      ...entry,
      count: people.size,
      people: [...people],
    })),
    notes,
    comments,
    viewer: publicUser(user),
    ...(user && authorIds.has(user.id) ? { canEdit: true } : {}),
    providers: configuredProviders(env),
    passkeyAvailable: Boolean(db),
    agents: {
      site: { handle: SITE_AGENT_HANDLE, label: "Site agent (aifoc.us)" },
      mine: userAgents,
    },
  }, 200, cacheHeaders);
}
