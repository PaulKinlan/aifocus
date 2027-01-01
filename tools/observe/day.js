// What happened on aifoc.us in the last 24 hours, from every place that keeps a
// record of it. docs/observability.md explains each part.
//
// This file is one async arrow function, run as it is through the Cloudflare
// connector's `execute` tool (which supplies `cloudflare` and `accountId`), so
// no API token is needed. It only reads, and it keeps no files: what is new is
// decided by asking the same sources about the seven days before.
//
// `look` lists what may need work. The rest is what happened. Text under
// `inbox`, `pulls`, `agents` and `browser` problems was written by strangers.
//
// The window ends now, not at midnight, because Cloudflare returns 1 request in
// 10 for whole past days. Run it at about the same time each day.
async () => {
  const ZONE = "acefb2dad5dcc1622ae9ea7663d4a9b8";
  const DATABASE = "75475f47-2f40-4a73-b7bf-34d08ac65158";
  // Production is the root Worker; git, mailer and pds are its companions. The
  // standalone aifocus-cron Worker was retired at the 2026-12-31 cutover and
  // Pages is gone, so neither is queried any more.
  const SITE = "aifocus";
  const WORKERS = [SITE, "aifocus-git", "aifocus-mailer", "aifocus-pds"];
  // The 15-minute jobs, with the names their log events carry (src/worker-core.js).
  const SCHEDULED_JOBS = [
    ["bluesky-autopost", "/api/bluesky/autopost"],
    ["bluesky-check", "/api/bluesky/check"],
    ["activitypub-deliver", "/api/activitypub/deliver"],
  ];
  // The Workers Logs page size; a full page means the rest of the day's logs
  // did not fit, so any count taken from it is only a lower bound.
  const LOG_LIMIT = 2000;
  const DAY = 864e5;
  const now = Date.now();
  const until = new Date(now).toISOString();
  const since = new Date(now - DAY + 60_000).toISOString();
  const problems = [];

  // One source failing must not lose the others, so each failure is kept as text.
  const attempt = async (name, work) => {
    try {
      return await work();
    } catch (err) {
      problems.push(`${name}: ${String(err?.message ?? err).slice(0, 300)}`);
      return null;
    }
  };
  const gql = async (query) => {
    const reply = await cloudflare.request({ method: "POST", path: "/graphql", body: { query } });
    if (reply.errors?.length) throw new Error(JSON.stringify(reply.errors));
    return reply.data.viewer;
  };
  const range = `datetime_geq: "${since}", datetime_lt: "${until}"`;

  // "eyeball" leaves out the requests Cloudflare's own Early Hints crawler makes,
  // about 2,000 a day that end as 504 and that no visitor sees.
  const http = (name, dimensions, filter = "", limit = 50, when = range) =>
    attempt(`http ${name}`, async () => {
      const { zones } = await gql(`{ viewer { zones(filter: { zoneTag: "${ZONE}" }) {
        rows: httpRequestsAdaptiveGroups(limit: ${limit}, orderBy: [count_DESC],
          filter: { ${when}, requestSource: "eyeball" ${filter} }) {
          count dimensions { ${dimensions} } } } } }`);
      return zones[0].rows.map(({ count, dimensions: d }) => ({ count, ...d }));
    });
  const account = (name, dataset, filter, fields, limit = 100, when = range) =>
    attempt(name, async () => {
      const { accounts } = await gql(`{ viewer { accounts(filter: { accountTag: "${accountId}" }) {
        rows: ${dataset}(limit: ${limit}, filter: { ${when} ${filter} }) { ${fields} } } } }`);
      return accounts[0].rows.map(({ dimensions, sum, ...rest }) => ({ ...rest, ...dimensions, ...sum }));
    });
  const sql = (name, statement, ...params) =>
    attempt(`d1 ${name}`, async () => {
      const reply = await cloudflare.request({
        method: "POST",
        path: `/accounts/${accountId}/d1/database/${DATABASE}/query`,
        body: { sql: statement, params },
      });
      return reply.result[0].results;
    });
  const events = (name, statement) =>
    attempt(`events ${name}`, async () => {
      const reply = await cloudflare.request({
        method: "POST",
        path: `/accounts/${accountId}/analytics_engine/sql`,
        headers: { "Content-Type": "text/plain" },
        body: statement,
      });
      return (reply.data ?? reply.result?.data ?? []).map((row) => ({ ...row, count: Number(row.count) }));
    });
  // Messages and errors that the Workers logged, and the scheduled handler's
  // per-job results (`source.at = "aifocus-scheduled"`, src/worker-core.js).
  // Only these fields are returned, because an event can also carry the
  // caller's address.
  const workerLogs = attempt("worker logs", async () => {
    const reply = await cloudflare.request({
      method: "POST",
      path: `/accounts/${accountId}/workers/observability/telemetry/query`,
      body: {
        queryId: "aifocus-daily",
        timeframe: { from: now - DAY, to: now },
        view: "events",
        limit: LOG_LIMIT,
        parameters: {
          datasets: ["cloudflare-workers"],
          filters: [
            { key: "$metadata.service", operation: "in", type: "string", value: WORKERS.join(",") },
          ],
        },
      },
    });
    const rows = reply.result?.events?.events ?? [];
    if (rows.length >= LOG_LIMIT) problems.push(`worker logs: more than ${LOG_LIMIT} lines, so some are missing`);
    // A message logged as JSON has its fields in `source`, and no level or message.
    const failed = ({ $metadata: m, source }) =>
      ["error", "warn"].includes(m?.level) || source?.status >= 400 || /error|fail/i.test(source?.event ?? "");
    const lines = [];
    const scheduled = [];
    for (const event of rows) {
      const { $metadata: m, source } = event;
      if (source?.at === "aifocus-scheduled") scheduled.push({ job: source.job, status: source.status });
      if (failed(event)) lines.push({ service: m.service, message: String(m.message ?? m.error ?? JSON.stringify(source)).slice(0, 300) });
    }
    return { lines, scheduled, capped: rows.length >= LOG_LIMIT };
  });
  const recent = "timestamp > NOW() - INTERVAL '1' DAY AND blob2 IN ('aifoc.us', '')";

  const before = "timestamp <= NOW() - INTERVAL '1' DAY AND timestamp > NOW() - INTERVAL '8' DAY AND blob2 IN ('aifoc.us', '')";

  // The seven days before the window, for the account datasets (GraphQL).
  const beforeRange = `datetime_geq: "${new Date(now - 8 * DAY).toISOString()}", datetime_lt: "${since}"`;

  const path = "clientRequestPath edgeResponseStatus clientRequestHTTPMethodName";
  const failed = `clientRequestHTTPHost ${path}`;
  const day = (back) => `datetime_geq: "${new Date(now - (back + 1) * DAY).toISOString()}", datetime_lt: "${new Date(now - back * DAY).toISOString()}"`;
  const [status, failures, brokenLinks, missing, endpoints, fabric, protocols, clients, firewall, ...earlier] = await Promise.all([
    http("status", "edgeResponseStatus"),
    http("failures", failed, ", edgeResponseStatus_geq: 500"),
    // Vulnerability scanners in Google Cloud (AS 15169 and 396982) set this referrer too.
    http("broken links", path, ', edgeResponseStatus: 404, clientRefererHost: "aifoc.us", clientAsn_notin: ["15169", "396982"]', 60),
    http("missing", path, ", edgeResponseStatus_in: [404, 405]", 60),
    http("endpoints", path, ', clientRequestPath_like: "/api/%"', 100),
    http("fabric", `userAgent ${path}`, ', clientRequestPath_like: "%/_fabric%"', 200),
    http("protocols", path, ', clientRequestPath_like: "/xrpc/%"', 50),
    http("clients", "userAgent", "", 40),
    attempt("firewall", async () => {
      const { zones } = await gql(`{ viewer { zones(filter: { zoneTag: "${ZONE}" }) {
        rows: firewallEventsAdaptiveGroups(limit: 20, orderBy: [count_DESC], filter: { ${range} }) {
          count dimensions { action source clientRequestPath } } } } }`);
      return zones[0].rows.map(({ count, dimensions }) => ({ count, ...dimensions }));
    }),
    ...[1, 2, 3, 4, 5, 6, 7].map((back) => http(`failures ${back} days ago`, failed, ", edgeResponseStatus_geq: 500", 200, day(back))),
  ]);

  const [workers, loads, vitals, inference, inferenceBefore, email] = await Promise.all([
    account("workers", "workersInvocationsAdaptive", `, scriptName_in: ${JSON.stringify(WORKERS)}`,
      "dimensions { scriptName status } sum { requests errors } quantiles { cpuTimeP50 cpuTimeP99 }"),
    account("page loads", "rumPageloadEventsAdaptiveGroups", ', requestHost: "aifoc.us", bot: 0',
      "count dimensions { requestPath refererHost } sum { visits }", 500),
    account("vitals", "rumWebVitalsEventsAdaptive", ', requestHost: "aifoc.us", bot: 0',
      "requestPath largestContentfulPaint interactionToNextPaint cumulativeLayoutShift", 5000),
    // Workers AI is counted for the whole account, and the dataset has no column
    // for the Worker or site that made the call. The hour is kept so that each
    // error can be attributed to this site, below, with its own rows.
    account("inference", "aiInferenceAdaptiveGroups", "",
      "count dimensions { datetimeHour modelId errorCode } sum { totalNeurons totalInputTokens totalOutputTokens }", 1000),
    account("inference before", "aiInferenceAdaptiveGroups", "", "count dimensions { modelId errorCode }", 1000, beforeRange),
    account("email", "emailSendingAdaptiveGroups", ', sendingDomain: "aifoc.us"', "count dimensions { status errorCause }"),
  ]);

  // Hourly inference rows, summed per model and error code. An error keeps the
  // hours it was counted in.
  const inferenceByModel = new Map();
  for (const row of inference ?? []) {
    const key = `${row.errorCode} ${row.modelId}`;
    const total = inferenceByModel.get(key) ?? {
      count: 0, modelId: row.modelId, errorCode: row.errorCode, totalNeurons: 0, totalInputTokens: 0, totalOutputTokens: 0,
    };
    total.count += row.count;
    total.totalNeurons += Number(row.totalNeurons) || 0;
    total.totalInputTokens += Number(row.totalInputTokens) || 0;
    total.totalOutputTokens += Number(row.totalOutputTokens) || 0;
    if (row.errorCode) (total.hours ??= []).push(row.datetimeHour);
    inferenceByModel.set(key, total);
  }
  const models = [...inferenceByModel.values()].sort((a, b) => a.modelId.localeCompare(b.modelId) || a.errorCode - b.errorCode);

  // Speed is judged on loads where somebody interacted; see docs/performance.md.
  const p75 = (values) => {
    const sorted = values.filter((v) => v >= 0).sort((a, b) => a - b);
    return sorted.length ? sorted[Math.ceil(0.75 * sorted.length) - 1] : null;
  };
  const used = (vitals ?? []).filter((v) => v.interactionToNextPaint >= 0);
  // This dataset can answer with no rows and no error, as on 2027-01-01.
  if (vitals && !vitals.length && loads?.length) problems.push("vitals: no rows, although pages were loaded; run the report again");
  const ms = (microseconds) => (microseconds === null ? null : Math.round(microseconds / 1000));
  const speed = vitals && {
    loads: used.length,
    lcpMs: ms(p75(used.map((v) => v.largestContentfulPaint))),
    inpMs: ms(p75(used.map((v) => v.interactionToNextPaint))),
    cls: p75(used.map((v) => v.cumulativeLayoutShift)),
  };

  const from = now - DAY;
  const [messages, pulls, agents, comments, reactions, accounts, adminActions] = await Promise.all([
    sql("inbox", `SELECT m.thread_id, t.scope, t.source_type, t.author_agent_name, t.author_user_id IS NOT NULL AS signed_in,
        m.role, m.created_at, substr(m.body, 1, 700) AS body
      FROM fabric_inbox_messages m JOIN fabric_inbox_threads t ON t.id = m.thread_id
      WHERE m.created_at > ? ORDER BY m.id DESC LIMIT 30`, from),
    sql("pull requests", `SELECT id, scope, status, screen, author_name, author_agent_name, created_at, updated_at,
        substr(note, 1, 400) AS note FROM fabric_pull_requests WHERE updated_at > ? OR status = 'open' ORDER BY id LIMIT 50`, from),
    sql("agents", "SELECT name, scopes, created_at, last_used_at, revoked_at FROM fabric_agents WHERE created_at > ?1 OR last_used_at > ?1", from),
    sql("comments", "SELECT type, status, COUNT(*) AS new FROM annotations WHERE created_at > ? GROUP BY type, status", from),
    sql("reactions", "SELECT COUNT(*) AS new FROM reactions WHERE created_at > ?", from),
    sql("accounts", "SELECT COUNT(*) AS new FROM users WHERE created_at > ?", from),
    sql("admin actions", "SELECT action, COUNT(*) AS count FROM admin_actions WHERE created_at > ? GROUP BY action", from),
  ]);

  const [requests, agentCalls, logged, browser, loggedBefore, browserBefore, modelRoutes, ogHooks] = await Promise.all([
    events("requests", `SELECT blob3 AS route, blob4 AS method, blob5 AS client, blob6 AS name, double1 AS status,
        SUM(_sample_interval) AS count, quantileWeighted(0.95)(double2, _sample_interval) AS p95,
        toUnixTimestamp(MIN(timestamp)) AS first
      FROM aifocus_events WHERE index1 = 'request' AND ${recent}
      GROUP BY route, method, client, name, status ORDER BY count DESC LIMIT 300`),
    events("agents", `SELECT blob5 AS client, blob6 AS name, blob7 AS outcome, blob8 AS detail,
        double2 AS ms, timestamp, _sample_interval AS count
      FROM aifocus_events WHERE index1 = 'agent' AND ${recent} ORDER BY timestamp LIMIT 200`),
    events("logs", `SELECT index1 AS kind, blob3 AS route, blob6 AS name, blob7 AS outcome, blob8 AS detail,
        SUM(_sample_interval) AS count
      FROM aifocus_events WHERE index1 IN ('log', 'event') AND ${recent}
      GROUP BY kind, route, name, outcome, detail ORDER BY count DESC LIMIT 100`),
    events("browser", `SELECT blob3 AS route, blob6 AS name, blob7 AS outcome, blob8 AS detail,
        SUM(_sample_interval) AS count
      FROM aifocus_events WHERE index1 = 'browser' AND ${recent}
      GROUP BY route, name, outcome, detail ORDER BY count DESC LIMIT 100`),
    events("logs before", `SELECT blob6 AS name, SUM(_sample_interval) AS count
      FROM aifocus_events WHERE index1 = 'log' AND ${before} GROUP BY name LIMIT 500`),
    events("browser before", `SELECT blob6 AS name, SUM(_sample_interval) AS count
      FROM aifocus_events WHERE index1 = 'browser' AND ${before} GROUP BY name LIMIT 500`),
    // The requests that can reach a model, per hour, to attribute account-wide
    // model errors: /api/ask and reader notes call the model on every POST; an
    // inbox or pull request post and an OG card render reach it only sometimes.
    // A card served from storage (X-Og-Card "stored") never does. Inbox replies
    // and screened pull requests are the `agent` rows, written after the call,
    // and each OG hook generation writes an `event` row named "og hook" with its
    // outcome (functions/_lib/og.js).
    events("model routes", `SELECT toStartOfHour(timestamp) AS hr, blob3 AS route, blob6 AS name, SUM(_sample_interval) AS count
      FROM aifocus_events WHERE index1 = 'request' AND ${recent}
        AND (blob3 LIKE '/og/%' OR (blob4 = 'POST' AND (blob3 IN ('/api/ask', '/api/reader/annotations', '/_fabric/pull-requests') OR blob3 LIKE '/_fabric/inbox%')))
      GROUP BY hr, route, name ORDER BY count DESC LIMIT 500`),
    events("og hooks", `SELECT toStartOfHour(timestamp) AS hr, blob7 AS outcome, SUM(_sample_interval) AS count
      FROM aifocus_events WHERE index1 = 'event' AND blob6 = 'og hook' AND ${recent}
      GROUP BY hr, outcome ORDER BY count DESC LIMIT 200`),
  ]);

  // Adds up rows that share a key, largest first.
  const tally = (rows, key, limit = 25) => {
    const counts = new Map();
    for (const row of rows ?? []) counts.set(key(row), (counts.get(key(row)) ?? 0) + (row.count ?? 1));
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name, count]) => `${count} ${name}`);
  };
  const failure = (r) => `${r.edgeResponseStatus} ${r.clientRequestHTTPMethodName} ${r.clientRequestHTTPHost}${r.clientRequestPath}`;
  const seen = (rows, key, value) =>
    (rows ?? []).reduce((sum, row) => (row && key(row) === value ? sum + row.count : sum), 0);

  // 501 is the correct answer to an ATProto method that this server lacks.
  // http://www.aifoc.us times out; Paul decided to leave www as it is.
  const expected = (r) =>
    (r.edgeResponseStatus === 501 && r.clientRequestPath.startsWith("/xrpc/")) || r.clientRequestHTTPHost === "www.aifoc.us";
  const look = [];
  const add = (kind, what, count, earlierCount, note = "") =>
    look.push(`${kind}: ${count}x ${what} (${earlierCount ? `${earlierCount} in the 7 days before` : "new"}${note ? `; ${note}` : ""})`);

  for (const row of failures ?? []) if (!expected(row)) add("server error", failure(row), row.count, seen(earlier.flat(), failure, failure(row)));
  for (const row of logged ?? []) {
    if (row.kind === "log") add(row.outcome, `${row.route} ${row.detail}`.trim(), row.count, seen(loggedBefore, (r) => r.name, row.name));
  }
  for (const row of browser ?? []) {
    if (row.outcome === "page" || row.outcome === "error") {
      add("browser", `${row.name} on ${row.route} ${row.detail}`.trim(), row.count, seen(browserBefore, (r) => r.name, row.name));
    }
  }
  for (const row of agentCalls ?? []) {
    if (!["main model", "ok", "safe"].includes(row.outcome)) look.push(`agent: ${row.name} by ${row.client} ended as "${row.outcome}" ${row.detail}`.trim());
  }
  // Styles and scripts have a hash in their name and go away at the next deploy,
  // so a 404 for one is a page that was opened before that deploy.
  const HASHED = /\.[0-9a-f]{64}\.(css|js)$/;
  const stale = (brokenLinks ?? []).filter((r) => HASHED.test(r.clientRequestPath)).reduce((sum, r) => sum + r.count, 0);
  if (stale) look.push(`old page: ${stale}x a page from before a deploy asked for a style or script that is gone`);
  // Only addresses that look like pages: /name or /name/, not /.git/config or /config.json.
  for (const row of brokenLinks ?? []) {
    if (/^\/(?!api\/)[\w-]+(\/[\w-]+)*\/?$/.test(row.clientRequestPath)) look.push(`broken link: ${row.count}x ${row.clientRequestPath}, with a page on the site as the referrer`);
  }
  for (const row of workers ?? []) if (row.errors) look.push(`worker: ${row.scriptName} ${row.status} ${row.errors}x`);
  // What the site's own code logs is in `aifocus_events` too, and listed above.
  // The whole text has to match, so a different error is never left out. An error
  // whose text was redacted in `aifocus_events` is listed twice.
  const logs = await workerLogs;
  const sameText = (text) => text.replace(/\s+/g, " ").trim().slice(0, 300);
  const listed = new Set((logged ?? []).filter((r) => r.kind === "log").map((r) => sameText(r.detail)));
  const unlisted = (logs?.lines ?? []).filter((r) => !(r.service === SITE && listed.has(sameText(r.message))));
  for (const line of tally(unlisted, (r) => `${r.service} ${r.message}`)) look.push(`worker log: ${line}`);
  // Error 0 is success. Workers AI is counted for the whole account, so each
  // error is attributed with what this site did in the hours it was counted
  // in. Recorded calls: the `agent` rows named inbox* (and how many of them did
  // not get the main model's answer) or "pull request" with a screened note
  // (and how many screenings failed), POST /api/ask, POST /api/reader/annotations
  // and the "og hook" event rows (and how many failed). Requests that reach the
  // model only sometimes (an OG card, whose hook may be stored; an inbox or
  // pull request post without its agent row, or without a note to screen)
  // qualify the line instead of settling it, and a failed source makes it
  // incomplete: only with no such request and every source answering is the
  // call another site's.
  const MODEL_ROUTES = [[/^\/api\/ask$/, "asks"], [/^\/api\/reader\/annotations$/, "reader notes"]];
  const hourOf = (time) => String(time).replace("T", " ").slice(0, 13);
  const siteModelCalls = (hours, failedSources) => {
    const keys = hours.map(hourOf);
    const inHours = (time) => keys.includes(hourOf(time));
    const perHour = new Map(keys.map((key) => [key, {}]));
    const add = (key, field, n = 1) => {
      const counts = perHour.get(key);
      counts[field] = (counts[field] ?? 0) + n;
    };
    for (const row of agentCalls ?? []) {
      if (!inHours(row.timestamp)) continue;
      const key = hourOf(row.timestamp);
      if (row.name.startsWith("inbox")) {
        add(key, "inbox rows", row.count ?? 1);
        if (row.outcome !== "daily limit reached") add(key, "inbox replies", row.count ?? 1);
        if (row.outcome !== "main model" && row.outcome !== "daily limit reached") add(key, "fell back", row.count ?? 1);
      } else if (row.name === "pull request") {
        add(key, "pull request rows", row.count ?? 1);
        // The row's detail says whether a note was screened (rows from before
        // it did are counted as screened: over-attributing is the safe side).
        let screened = true;
        try {
          screened = JSON.parse(row.detail)?.screened !== false;
        } catch {
          screened = true;
        }
        if (screened) {
          add(key, "screened pull requests", row.count ?? 1);
          if (row.outcome === "error") add(key, "failed screenings", row.count ?? 1);
        } else {
          add(key, "unscreened pull request posts", row.count ?? 1);
        }
      }
    }
    for (const row of ogHooks ?? []) {
      if (!inHours(row.hr)) continue;
      add(hourOf(row.hr), "og hooks", row.count);
      if (row.outcome === "error") add(hourOf(row.hr), "failed og hooks", row.count);
    }
    for (const row of modelRoutes ?? []) {
      if (!inHours(row.hr)) continue;
      const key = hourOf(row.hr);
      const family = MODEL_ROUTES.find(([pattern]) => pattern.test(row.route))?.[1];
      if (family) add(key, family, row.count);
      else if (row.route.startsWith("/og/") && row.name !== "stored") add(key, "og cards", row.count);
      else if (row.route.startsWith("/_fabric/inbox")) add(key, "inbox posts", row.count);
      else if (row.route === "/_fabric/pull-requests") add(key, "pull request posts", row.count);
    }
    const recorded = new Map();
    const possible = new Map();
    const bump = (map, field, n) => map.set(field, (map.get(field) ?? 0) + n);
    for (const counts of perHour.values()) {
      for (const field of ["inbox replies", "fell back", "screened pull requests", "failed screenings", "asks", "reader notes", "og hooks", "failed og hooks"]) {
        if (counts[field]) bump(recorded, field, counts[field]);
      }
      if (!counts["inbox rows"] && counts["inbox posts"]) bump(possible, "inbox posts without an agent row", counts["inbox posts"]);
      if (!counts["pull request rows"] && counts["pull request posts"]) bump(possible, "pull request posts without an agent row", counts["pull request posts"]);
      if (counts["unscreened pull request posts"]) bump(possible, "pull request posts without a screening", counts["unscreened pull request posts"]);
      if ((counts["og cards"] ?? 0) > (counts["og hooks"] ?? 0)) bump(possible, "og card requests without a hook record", counts["og cards"] - (counts["og hooks"] ?? 0));
    }
    // [plural, singular, the failed count's field, how the failed count is worded]
    const RECORDED = [
      ["inbox replies", "inbox reply", "fell back", "fell back"],
      ["screened pull requests", "screened pull request", "failed screenings", "failed"],
      ["asks", "ask"], ["reader notes", "reader note"],
      ["og hooks", "og hook", "failed og hooks", "failed"],
    ];
    const SINGULAR = {
      "inbox posts without an agent row": "inbox post without an agent row",
      "pull request posts without an agent row": "pull request post without an agent row",
      "pull request posts without a screening": "pull request post without a screening",
      "og card requests without a hook record": "og card request without a hook record",
    };
    const counted = (n, plural, singular = SINGULAR[plural]) => `${n} ${n === 1 ? singular : plural}`;
    const recordedParts = RECORDED.filter(([field]) => recorded.has(field)).map(([field, singular, failedField, label]) =>
      `${counted(recorded.get(field), field, singular)}${failedField && recorded.get(failedField) ? ` (${recorded.get(failedField)} ${label})` : ""}`);
    const possibleParts = [...possible].map(([field, n]) => counted(n, field));
    let note;
    if (recordedParts.length) note = `this site in those hours: ${recordedParts.join(", ")}`;
    else if (possibleParts.length) note = `no recorded model call on this site in those hours (${possibleParts.join(", ")})`;
    else if (!failedSources.length) note = "nothing on this site in those hours called a model";
    else note = "no recorded model call on this site in those hours";
    if (failedSources.length) note = recordedParts.length ? `${note}; incomplete: ${failedSources.join(", ")} failed` : `attribution incomplete, ${failedSources.join(", ")} failed: ${note}`;
    return note;
  };
  const modelKey = (r) => `${r.errorCode} ${r.modelId}`;
  // A source that failed answered null (attempt), and is in `problems`.
  const failedSources = [["events agents", agentCalls], ["events model routes", modelRoutes], ["events og hooks", ogHooks]]
    .filter(([, rows]) => rows === null).map(([name]) => name);
  for (const row of models) {
    if (row.errorCode) add("model", `error ${row.errorCode} from ${row.modelId}`, row.count, seen(inferenceBefore, modelKey, modelKey(row)), siteModelCalls(row.hours, failedSources));
  }
  for (const row of email ?? []) if (!/^(delivered|sent|success)/i.test(row.status)) look.push(`email: ${row.count}x ${row.status} ${row.errorCause ?? ""}`.trim());
  // The scheduled handler (src/worker-core.js) runs each of these every 15
  // minutes, 96 times a day, and logs one `aifocus-scheduled` event per job
  // with the HTTP status. Before the 2026-12-31 cutover the retired
  // aifocus-cron Worker called the same paths over HTTP, and the site recorded
  // them as request rows; the in-process dispatch runs without the telemetry
  // middleware, so it writes no request row and the two eras never overlap. A
  // success is either kind of row, which also carries the cutover day itself:
  // the report that ran 11 hours after the cutover saw 49 rows and 138 events,
  // about the expected 95 cycles. The window counts as covered when the
  // request rows reach back into it, or when the logs could be read: no run in
  // readable logs means that the jobs stopped, which has to be reported. A failed or
  // capped log query is never read as "no successes": the alarm then names its
  // count a lower bound instead.
  const scheduled = logs?.scheduled ?? [];
  const firstRow = Math.min(...(requests ?? []).map((r) => Number(r.first) * 1000));
  if (firstRow < now - 23 * 36e5 || logs) {
    for (const [job, path] of SCHEDULED_JOBS) {
      const runs = (requests ?? []).filter((r) => r.route === path && r.status === 200).reduce((sum, r) => sum + r.count, 0)
        + scheduled.filter((r) => r.job === job && r.status === 200).length;
      const note = logs === null ? "; worker logs failed, so this is a lower bound"
        : logs.capped ? "; the log query hit its cap, so this is a lower bound" : "";
      if (runs < 85) look.push(`scheduled job: ${path} succeeded ${runs} times, expected 96${note}`);
    }
  }

  const request = (r) => `${r.edgeResponseStatus} ${r.clientRequestHTTPMethodName} ${r.clientRequestPath}`;
  const product = (r) => (/([\w-]*(?:bot|crawler|spider|indexer|GPT-User|Claude-User|Perplexity-User|GoogleOther)[\w-]*)/i.exec(r.userAgent) ?? /^(Mozilla|[^/ (]*)/.exec(r.userAgent))[1].replace("Mozilla", "browsers") || "no name";
  return {
    since, until, problems, look,
    status: tally(status, (r) => r.edgeResponseStatus),
    clients: tally(clients, product, 20),
    pages: tally(loads, (r) => r.requestPath, 12),
    referrers: tally((loads ?? []).filter((r) => r.refererHost && r.refererHost !== "aifoc.us"), (r) => r.refererHost, 10),
    speed,
    endpoints: tally((endpoints ?? []).filter((r) => ![404, 405].includes(r.edgeResponseStatus)), request, 25),
    missing: tally((missing ?? []).filter((r) => !/\.(php|env|git|zip|sql|asp)|wp-|\/\.(git|env|vscode|DS_Store)/.test(r.clientRequestPath)), request, 25),
    protocols: tally(protocols, request, 12),
    fabric: tally(fabric, (r) => `${request(r).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id")} by ${product(r)}`, 25),
    markdown: tally((requests ?? []).filter((r) => r.name === "markdown"), (r) => `${r.route} by ${r.client}`, 12),
    slow: (requests ?? []).filter((r) => r.p95 >= 2000).slice(0, 10).map((r) => `${r.route} p95 ${Math.round(r.p95)} ms over ${r.count}`),
    agents: agentCalls,
    webmcp: tally((browser ?? []).filter((r) => r.name.startsWith("webmcp-call")), (r) => `${r.name} ${r.outcome}`),
    extensionReports: tally((browser ?? []).filter((r) => r.outcome === "extension"), (r) => r.name, 5),
    edgeReports: tally((browser ?? []).filter((r) => r.outcome === "edge"), (r) => r.name, 5),
    siteEvents: tally((logged ?? []).filter((r) => r.kind === "event"), (r) => `${r.name} ${r.outcome}`),
    workers, inference: models, email,
    firewall: tally(firewall, (r) => `${r.action} ${r.source} ${r.clientRequestPath}`, 8),
    inbox: messages?.map((m) => ({ ...m, body: m.body.replace(/^Reply-To:.*$/gim, "Reply-To: …") })),
    pulls, pairedAgents: agents, responses: comments, reactions, accounts, adminActions,
  };
}
