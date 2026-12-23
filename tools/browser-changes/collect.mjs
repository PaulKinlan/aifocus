#!/usr/bin/env node
// tools/browser-changes/collect.mjs - collect one week of browser changes for
// /browser-changes/. See tools/browser-changes/README.md.
//
//   node tools/browser-changes/collect.mjs                # last complete ISO week
//   node tools/browser-changes/collect.mjs --week 2026-w51
//   node tools/browser-changes/collect.mjs --dry-run      # print, write nothing
//
// Sources (every entry keeps links to the primary source it came from):
//   - Chromium runtime_enabled_features.json5, WebKit UnifiedWebPreferences.yaml
//     and Gecko StaticPrefList.yaml: the feature-flag files each engine gates web
//     features with. Diffed against the snapshot from the previous run, so every
//     new flag, status change and removal shows up, AI-related or not.
//   - chromestatus.com features API: entries created or edited in the week.
//   - Ladybird and Servo commits, and Mozilla's and WebKit's standards-positions
//     issues (GitHub API; needs GITHUB_TOKEN or GH_TOKEN).
//
//   - WebKit, Gecko and Chromium commits, and releases and commits of AI libraries
//     that run in the browser, from the places named in data/browserchanges/code.json.
//   - W3C discussion: issues and pull requests in the repos, and threads on the
//     mailing lists, named in data/browserchanges/w3c.json.
//
// Writes:
//   data/browserchanges/weeks/<week>.json   the week's entries (generated, do not hand-edit)
//   data/browserchanges/ledger.json         first-seen / last-verified date per entry key
//   tools/browser-changes/snapshots/*.json  flag snapshots the next run diffs against
//   content/browser-changes/<week>.md       the page, created once; the summary and
//                                           highlights in it are written by hand or by
//                                           the weekly routine and never overwritten

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  reportWindow, ymd, parseChromium, parseWebKit, parseGecko, diffFlags,
  compileTopics, scoreEntry, chromiumCommitLinks, looksLikeFeatureCommit, WEBKIT_NON_WEB,
  parseMailIndex, threadSubject, isMailNoise,
  groupCommits, isHousekeeping, mentionsWeb, messageBody,
} from "./lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SNAP_DIR = path.join(ROOT, "tools", "browser-changes", "snapshots");
const DATA_DIR = path.join(ROOT, "data", "browserchanges");
const WEEKS_DIR = path.join(DATA_DIR, "weeks");
const LEDGER = path.join(DATA_DIR, "ledger.json");
const CONTENT_DIR = path.join(ROOT, "content", "browser-changes");
const UA = "aifocus-browser-changes/1.0 (+https://aifoc.us/browser-changes/)";
const MAX_BYTES = 8 * 1024 * 1024;

const ENGINES = [
  {
    id: "chromium", label: "Chromium", repo: "chromium/chromium", branch: "main",
    file: "third_party/blink/renderer/platform/runtime_enabled_features.json5",
    parse: parseChromium,
    view: (sha, file, line) => `https://chromium.googlesource.com/chromium/src/+/${sha}/${file}${line ? `#${line}` : ""}`,
    search: (name) => `https://source.chromium.org/search?q=${encodeURIComponent(`"${name}" file:runtime_enabled_features.json5`)}`,
  },
  {
    id: "webkit", label: "WebKit", repo: "WebKit/WebKit", branch: "main",
    file: "Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml",
    parse: parseWebKit,
    skip: (flag) => WEBKIT_NON_WEB.has(flag.status),
  },
  {
    id: "gecko", label: "Gecko", repo: "mozilla-firefox/firefox", branch: "main",
    file: "modules/libpref/init/StaticPrefList.yaml",
    parse: parseGecko,
    search: (name) => `https://searchfox.org/mozilla-central/search?q=${encodeURIComponent(name)}`,
  },
];

// ---------------------------------------------------------------- args

function parseArgs(argv) {
  const a = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--week") a.week = argv[++i];
    else if (argv[i] === "--run-date") a.runDate = argv[++i];
    else if (argv[i] === "--dry-run") a.dryRun = true;
    else if (argv[i] === "--help") { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 28).join("\n")); process.exit(0); }
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  return a;
}

// ---------------------------------------------------------------- fetch

async function fetchText(url, headers = {}) {
  const res = await fetch(url, { headers: { "User-Agent": UA, ...headers } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_BYTES) throw new Error(`${url}: ${len} bytes is over the ${MAX_BYTES} cap`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error(`${url}: response over the ${MAX_BYTES} cap`);
  return text;
}

const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";

async function gh(pathAndQuery) {
  if (!TOKEN) throw new Error("no GITHUB_TOKEN");
  const text = await fetchText(`https://api.github.com/${pathAndQuery}`, {
    Authorization: `Bearer ${TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
  });
  return JSON.parse(text);
}

/** Every page of a GitHub list endpoint, up to `max` items (page by number; --paginate is not available here). */
async function ghList(pathAndQuery, max = 500) {
  const out = [];
  for (let page = 1; out.length < max; page++) {
    const sep = pathAndQuery.includes("?") ? "&" : "?";
    const items = await gh(`${pathAndQuery}${sep}per_page=100&page=${page}`);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out.slice(0, max);
}

// ---------------------------------------------------------------- engines

async function shaAt(repo, branch, when) {
  const [c] = await gh(`repos/${repo}/commits?sha=${branch}&until=${when.toISOString()}&per_page=1`);
  return c?.sha;
}

/** Commits that touched the flag file in the window, with their patches, newest first. */
async function fileCommits(engine, win) {
  const list = await ghList(`repos/${engine.repo}/commits?sha=${engine.branch}&path=${encodeURIComponent(engine.file)}&since=${win.start.toISOString()}&until=${win.end.toISOString()}`, 80);
  const out = [];
  for (const c of list) {
    const full = await gh(`repos/${engine.repo}/commits/${c.sha}`);
    const f = (full.files || []).find((x) => x.filename === engine.file);
    out.push({ sha: c.sha, message: c.commit.message, date: c.commit.committer?.date, url: c.html_url, patch: f?.patch || "" });
  }
  return out;
}

async function collectEngine(engine, win, notes) {
  const snapPath = path.join(SNAP_DIR, `${engine.id}.json`);
  const snapshot = fs.existsSync(snapPath) ? JSON.parse(fs.readFileSync(snapPath, "utf8")) : null;

  // With a token, pin both ends of the diff to the commits at the window's edges,
  // so the week is exact even when the run is late. Without one, read the branch
  // head and diff against whatever the last run saved.
  let endRef = engine.branch, endSha = null, baseFlags = snapshot?.flags || null, baseRef = snapshot?.ref || null;
  if (TOKEN) {
    try {
      endSha = await shaAt(engine.repo, engine.branch, win.end);
      endRef = endSha || engine.branch;
      if (!baseFlags || (snapshot && snapshot.window_end && snapshot.window_end !== ymd(win.start))) {
        const startSha = await shaAt(engine.repo, engine.branch, win.start);
        if (startSha) {
          baseFlags = engine.parse(await fetchText(`https://raw.githubusercontent.com/${engine.repo}/${startSha}/${engine.file}`));
          baseRef = startSha;
        }
      }
    } catch (e) {
      notes.push(`${engine.label}: could not pin the week to commits (${e.message}); diffed the branch head against the last snapshot.`);
    }
  }

  const text = await fetchText(`https://raw.githubusercontent.com/${engine.repo}/${endRef}/${engine.file}`);
  const flags = engine.parse(text);
  const newSnapshot = { engine: engine.id, file: engine.file, ref: endSha || engine.branch, fetched_at: new Date().toISOString(), window_end: ymd(win.end), flags };

  if (!baseFlags) {
    notes.push(`${engine.label}: no earlier snapshot, so this run only records a baseline; flag changes start with the next run.`);
    return { entries: [], snapshot: newSnapshot, flags };
  }

  let commits = [];
  if (TOKEN) {
    try { commits = await fileCommits(engine, win); }
    catch (e) { notes.push(`${engine.label}: could not list commits to the flag file (${e.message}).`); }
  }

  const changes = diffFlags(baseFlags, flags).filter((c) => !(engine.skip && engine.skip(c.flag) && (!c.status_before || engine.skip({ status: c.status_before }))));
  const sha = endSha || engine.branch;
  const entries = changes.map((c) => {
    const sources = [];
    const view = engine.view ? engine.view(sha, engine.file, c.kind === "flag-removed" ? null : c.flag.line)
      : `https://github.com/${engine.repo}/blob/${sha}/${engine.file}${c.kind === "flag-removed" ? "" : `#L${c.flag.line}`}`;
    sources.push({ label: c.kind === "flag-removed" ? "flag file" : "flag definition", href: view });
    // The commit whose patch adds or removes a line mentioning the flag name.
    const needle = new RegExp(`^[+-].*\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "m");
    const hit = commits.find((k) => needle.test(k.patch));
    if (hit) {
      sources.push({ label: `commit ${hit.sha.slice(0, 10)}: ${hit.message.split("\n")[0].slice(0, 90)}`, href: hit.url });
      if (engine.id === "chromium") sources.push(...chromiumCommitLinks(hit.message));
    } else {
      sources.push({ label: "commits to the flag file that week", href: `https://github.com/${engine.repo}/commits/${engine.branch}/${engine.file}?since=${ymd(win.start)}&until=${ymd(win.end)}` });
    }
    if (engine.search) sources.push({ label: "code search", href: engine.search(c.name) });
    return {
      key: `${engine.id}:flag:${c.name}`,
      engine: engine.id,
      source: "flag-file",
      kind: c.kind,
      name: c.name,
      title: c.flag.title || null,
      description: c.flag.description || "",
      status_before: c.status_before ?? null,
      status_after: c.status_after ?? null,
      origin_trial: c.flag.origin_trial || null,
      date: hit ? ymd(new Date(hit.date)) : null,
      sources,
    };
  });
  return { entries, snapshot: newSnapshot, flags };
}

// ---------------------------------------------------------------- chromestatus

function csDate(s) { return s ? s.slice(0, 10) : null; }

async function collectChromeStatus(win) {
  const q = `updated.when>=${ymd(win.start)} updated.when<${ymd(win.end)}`;
  const features = [];
  for (let start = 0; start < 1000; start += 50) {
    let body = await fetchText(`https://chromestatus.com/api/v0/features?q=${encodeURIComponent(q)}&num=50&start=${start}`);
    if (body.startsWith(")]}'")) body = body.slice(body.indexOf("\n") + 1);
    const page = JSON.parse(body);
    features.push(...page.features);
    if (page.features.length < 50 || features.length >= page.total_count) break;
  }
  // The query language has no upper bound on some deployments; enforce the window here.
  return features
    .filter((f) => { const u = csDate(f.updated?.when); return u && u >= ymd(win.start) && u < ymd(win.end); })
    .map((f) => {
      const created = csDate(f.created?.when);
      const chrome = f.browsers?.chrome || {};
      const sources = [{ label: "ChromeStatus entry", href: `https://chromestatus.com/feature/${f.id}` }];
      const spec = f.standards?.spec;
      if (spec) sources.push({ label: "specification", href: spec });
      for (const e of (f.resources?.docs || []).slice(0, 1)) sources.push({ label: "documentation", href: e });
      for (const e of (f.explainer_links || []).slice(0, 2)) sources.push({ label: "explainer", href: e });
      for (const s of f.stages || []) if (s.intent_thread_url) sources.push({ label: "blink-dev intent", href: s.intent_thread_url });
      const ms = [];
      if (chrome.origintrial?.start) ms.push(`origin trial M${chrome.origintrial.start}`);
      if (chrome.desktop) ms.push(`desktop M${chrome.desktop}`);
      if (chrome.android) ms.push(`Android M${chrome.android}`);
      const views = ["safari", "ff"].map((b) => f.browsers?.[b]?.view?.text && `${b === "ff" ? "Firefox" : "Safari"}: ${f.browsers[b].view.text}`).filter(Boolean);
      return {
        key: `chromestatus:${f.id}`,
        engine: "chromium",
        source: "chromestatus",
        kind: created && created >= ymd(win.start) ? "chromestatus-new" : "chromestatus-updated",
        name: f.name,
        title: null,
        description: (f.summary || "").replace(/\s+/g, " ").slice(0, 600),
        status_before: null,
        status_after: [chrome.status?.text, ...ms].filter(Boolean).join(", ") || null,
        feature_type: f.feature_type || null,
        components: f.blink_components || [],
        positions: views,
        date: csDate(f.updated?.when),
        created: created,
        sources: dedupeSources(sources),
      };
    });
}

// Links typed into ChromeStatus by hand can be plain http or not a URL at all.
function dedupeSources(list) {
  const seen = new Set();
  return list
    .map((s) => ({ ...s, href: s.href?.trim().replace(/^http:/i, "https:") }))
    .filter((s) => /^https:\/\//i.test(s.href || ""))
    .filter((s) => s.href && !seen.has(s.href) && seen.add(s.href));
}

// ---------------------------------------------------------------- GitHub-hosted projects

async function collectCommits(win, { id, label, repo, branch, filter }) {
  const list = await ghList(`repos/${repo}/commits?sha=${branch}&since=${win.start.toISOString()}&until=${win.end.toISOString()}`, 5000);
  return { id, label, all: list.length, entries: list
    .map((c) => ({ c, title: c.commit.message.split("\n")[0] }))
    .filter(({ title }) => filter(title))
    .map(({ c, title }) => ({
      key: `${id}:commit:${c.sha}`,
      engine: id,
      source: "commit",
      kind: "commit",
      name: title.slice(0, 160),
      title: null,
      description: messageBody(c.commit.message, 400),
      status_before: null,
      status_after: null,
      date: ymd(new Date(c.commit.committer?.date || c.commit.author?.date)),
      sources: [{ label: `commit ${c.sha.slice(0, 10)}`, href: c.html_url }],
    })) };
}

const span = (win) => `since=${win.start.toISOString()}&until=${win.end.toISOString()}`;

/** Commits in the configured paths of one browser engine that match a topic. */
async function collectBrowserCommits(win, src, topics) {
  const bySha = new Map();
  const read = await Promise.all(src.paths.map(async (p) => [p, await ghList(`repos/${src.repo}/commits?sha=${src.branch}&${span(win)}${p.path ? `&path=${encodeURIComponent(p.path)}` : ""}`, 3000)]));
  const ignore = src.ignore && new RegExp(src.ignore, "i");
  for (const [p, list] of read) for (const c of list) {
    const title = c.commit.message.split("\n")[0];
    if (ignore?.test(title) || (p.match && !new RegExp(p.match, "i").test(title))) continue;
    const known = bySha.get(c.sha) || { sha: c.sha, message: c.commit.message, date: c.commit.committer?.date, url: c.html_url, topics: new Set() };
    for (const t of p.topics || []) known.topics.add(t);
    bySha.set(c.sha, known);
  }
  const commits = [...bySha.values()].sort((a, b) => b.date.localeCompare(a.date));
  const entries = [];
  for (const g of groupCommits(commits)) {
    const title = g.titles.find((t) => !isHousekeeping(t) && scoreEntry(topics, t).score > 0) || g.titles.find((t) => !isHousekeeping(t));
    if (!title) continue;
    const forced = [...new Set(g.commits.flatMap((c) => [...c.topics]))];
    if (!forced.length && scoreEntry(topics, title).score < 2) continue;
    const newest = g.commits[0];
    const sources = g.commits.slice(0, 4).map((c) => ({ label: `commit ${c.sha.slice(0, 10)}`, href: c.url }));
    if (g.bug) sources.push({ label: `bug ${g.bug}`, href: `https://bugzilla.mozilla.org/show_bug.cgi?id=${g.bug}` });
    if (src.engine === "chromium") sources.push(...chromiumCommitLinks(newest.message));
    const bugzilla = src.engine === "webkit" && /https:\/\/bugs\.webkit\.org\/show_bug\.cgi\?id=(\d+)/.exec(newest.message);
    if (bugzilla) sources.push({ label: `bug ${bugzilla[1]}`, href: bugzilla[0] });
    entries.push({
      key: `${src.engine}:${g.id}`, engine: src.engine, source: "commit", kind: "commit",
      name: title.slice(0, 200), title: null, description: "", status_before: null, status_after: null,
      detail: messageBody(newest.message),
      date: ymd(new Date(newest.date)), sources: dedupeSources(sources), forced_topics: forced,
    });
  }
  return { read: commits.length, entries };
}

/** Releases, and commits that read as a change to the web build, of one AI library. */
async function collectLibrary(win, lib) {
  const inWindow = (t) => t && new Date(t) >= win.start && new Date(t) < win.end;
  const [releases, commits] = await Promise.all([
    lib.releases ? ghList(`repos/${lib.repo}/releases`, 200) : [],
    ghList(`repos/${lib.repo}/commits?sha=${lib.branch}&${span(win)}`, 1000),
  ]);
  const base = { engine: "library", group: lib.label, title: null, status_before: null, status_after: null, forced_topics: ["built-in-ai"] };
  const tag = lib.releases && new RegExp(lib.releases);
  const out = releases.filter((x) => !x.draft && !x.prerelease && inWindow(x.published_at) && tag.test(x.tag_name)).map((x) => ({
    ...base, key: `library:${lib.repo}:release:${x.tag_name}`, source: "release", kind: "release",
    name: `${lib.label} ${x.tag_name}`,
    description: (x.body || "").replace(/<!--[\s\S]*?-->/g, " ").replace(/[#*`>]|\[|\]\([^)]*\)/g, "").replace(/\s+/g, " ").trim().slice(0, 600),
    date: ymd(new Date(x.published_at)), sources: [{ label: "release notes", href: x.html_url }],
  }));
  const list = commits.map((c) => ({ sha: c.sha, message: c.commit.message, date: c.commit.committer?.date, url: c.html_url }));
  for (const g of groupCommits(list)) {
    if (isHousekeeping(g.title) || (lib.web_only && !mentionsWeb(g.title))) continue;
    out.push({
      ...base, key: `library:${lib.repo}:${g.id}`, source: "commit", kind: "commit", name: g.title.slice(0, 200), description: "", detail: messageBody(g.commits[0].message),
      date: ymd(new Date(g.commits[0].date)), sources: [{ label: `commit ${g.commits[0].sha.slice(0, 10)}`, href: g.commits[0].url }],
    });
  }
  return out;
}

async function collectPositions(win, { id, label, repo }) {
  const since = win.start.toISOString();
  const inWindow = (t) => t && new Date(t) >= win.start && new Date(t) < win.end;
  const [issues, comments] = await Promise.all([
    ghList(`repos/${repo}/issues?state=all&sort=updated&direction=desc&since=${since}`, 1000),
    ghList(`repos/${repo}/issues/comments?sort=created&direction=asc&since=${since}`, 2000),
  ]);
  // updated_at only holds the latest edit, so an earlier week also needs the comments made in it.
  const lastComment = new Map(comments.filter((c) => inWindow(c.created_at)).map((c) => [Number(c.issue_url.split("/").pop()), c.created_at]));
  const active = (i) => [i.created_at, i.closed_at, i.updated_at, lastComment.get(i.number)].filter(inWindow).sort().pop();
  return issues
    .filter((i) => !i.pull_request && active(i))
    .map((i) => {
      const position = (i.labels || []).map((l) => l.name).filter((n) => /^position:|^venue:|^topic:/i.test(n));
      const opened = inWindow(i.created_at);
      // Labels carry no date. An issue closed after this window had no final position yet.
      const undecided = i.closed_at && new Date(i.closed_at) >= win.end;
      return {
        key: `${id}:issue:${i.number}`,
        engine: id.split("-")[0],
        source: "standards-position",
        kind: opened ? "position-opened" : inWindow(i.closed_at) ? "position-closed" : "position-updated",
        name: i.title.slice(0, 200),
        title: null,
        description: position.filter((p) => !undecided || !/^position:/i.test(p)).join(", "),
        status_before: null,
        status_after: undecided
          ? "open"
          : position.find((p) => /^position:/i.test(p))?.replace(/^position:\s*/i, "") || i.state,
        date: ymd(new Date(active(i))),
        sources: [{ label: `${label} #${i.number}`, href: i.html_url }],
      };
    });
}

// ---------------------------------------------------------------- W3C discussion

const isBot = (u) => !u || u.type === "Bot" || /\[bot\]$/.test(u.login);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Threads in one repo that were opened, closed or commented on inside the window. */
async function collectW3cRepo(win, src) {
  const since = win.start.toISOString();
  const inWindow = (t) => t && new Date(t) >= win.start && new Date(t) < win.end;
  const issues = await ghList(`repos/${src.repo}/issues?state=all&sort=updated&direction=desc&since=${since}`, 1000);
  const comments = await ghList(`repos/${src.repo}/issues/comments?sort=created&direction=asc&since=${since}`, 3000);
  const byIssue = new Map();
  for (const c of comments) {
    if (!inWindow(c.created_at) || isBot(c.user)) continue;
    const n = Number(c.issue_url.split("/").pop());
    if (!byIssue.has(n)) byIssue.set(n, []);
    byIssue.get(n).push(c);
  }
  return issues.flatMap((i) => {
    const cs = byIssue.get(i.number) || [];
    const opened = inWindow(i.created_at), closed = inWindow(i.closed_at), merged = inWindow(i.pull_request?.merged_at);
    if (isBot(i.user) || !(opened || closed || cs.length) || /^editorial\b/i.test(i.title)) return [];
    const what = i.pull_request ? "pull request" : "issue";
    const events = [opened && "opened", merged ? "merged" : closed && "closed"].filter(Boolean);
    const people = new Set(cs.map((c) => c.user.login)).size;
    const last = [opened && i.created_at, closed && i.closed_at, ...cs.map((c) => c.created_at)].filter(Boolean).sort().pop();
    const sources = [{ label: `${src.repo}#${i.number}`, href: i.html_url }];
    if (cs.length) sources.push({ label: "first comment this week", href: cs[0].html_url });
    return [{
      key: `w3c:${src.repo}#${i.number}`,
      engine: "w3c", source: "w3c-github", kind: i.pull_request ? "w3c-pull" : "w3c-issue",
      name: i.title.slice(0, 200), title: null,
      description: "", group: src.group, forced_topics: src.topics || [], matched_only: !!src.matched_only,
      components: (i.labels || []).map((l) => l.name),
      activity: [`${what[0].toUpperCase()}${what.slice(1)}${events.length ? ` ${events.join(" and ")}` : ""}`, cs.length ? `${plural(cs.length, "comment")} from ${plural(people, "person", "people")} this week` : "no comments this week"].join(", "),
      comments: cs.length,
      status_before: null, status_after: null,
      date: ymd(new Date(last)), sources,
    }];
  });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Archive periods (monthly "2026Dec" or quarterly "2026OctDec") that overlap the window. */
async function mailPeriods(list, win) {
  const index = await fetchText(`https://lists.w3.org/Archives/Public/${list}/`);
  const last = new Date(win.end - 1);
  const months = [win.start, last].map((d) => d.getUTCFullYear() * 12 + d.getUTCMonth());
  const periods = new Set([...index.matchAll(/href="(\d{4}(?:[A-Z][a-z]{2}){1,2})\//g)].map((m) => m[1]));
  return [...periods].filter((p) => {
    const [, y, a, b] = /^(\d{4})([A-Z][a-z]{2})([A-Z][a-z]{2})?$/.exec(p);
    const from = Number(y) * 12 + MONTHS.indexOf(a), to = Number(y) * 12 + MONTHS.indexOf(b || a);
    return months.some((m) => m >= from && m <= to);
  });
}

async function collectW3cList(win, src) {
  const threads = new Map();
  for (const p of await mailPeriods(src.list, win)) {
    const base = `https://lists.w3.org/Archives/Public/${src.list}/${p}/`;
    for (const m of parseMailIndex(await fetchText(base), base)) {
      if (m.date < ymd(win.start) || m.date >= ymd(win.end) || isMailNoise(m.subject)) continue;
      const subject = threadSubject(m.subject);
      const id = subject.toLowerCase();
      if (!threads.has(id)) threads.set(id, { subject, messages: [] });
      threads.get(id).messages.push(m);
    }
  }
  const out = [];
  for (const { subject, messages } of threads.values()) {
    messages.sort((a, b) => a.date.localeCompare(b.date) || a.href.localeCompare(b.href));
    const sources = [{ label: `${src.list}: first message this week`, href: messages[0].href }];
    if (/minutes/i.test(subject)) {
      const body = await fetchText(messages[0].href);
      const minutes = /https:\/\/www\.w3\.org\/\d{4}\/\d{2}\/\d{2}-[\w-]*minutes(?:\.html)?/.exec(body);
      if (minutes) sources.unshift({ label: "meeting minutes", href: minutes[0] });
    }
    out.push({
      key: `w3c:${messages[0].href.replace("https://lists.w3.org/Archives/Public/", "")}`,
      engine: "w3c", source: "w3c-list", kind: /minutes/i.test(subject) ? "w3c-minutes" : "w3c-mail",
      name: subject.slice(0, 200), title: null, description: "", group: src.group,
      forced_topics: src.topics || [], matched_only: !!src.matched_only,
      activity: `${plural(messages.length, "message")} from ${plural(new Set(messages.map((m) => m.author)).size, "person", "people")} this week`,
      comments: messages.length,
      status_before: null, status_after: null, date: messages[messages.length - 1].date, sources,
    });
  }
  return out;
}

// ---------------------------------------------------------------- ledger + output

function loadJson(p, fallback) { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : fallback; }

function writeJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(value, null, 1) + "\n");
}

function pageStub(win) {
  const [year, wk] = win.id.split("-w");
  const last = new Date(win.end); last.setUTCDate(last.getUTCDate() - 1);
  const fmt = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `---
title: "ai and the web platform: browser changes, week ${Number(wk)} ${year}"
description: "Browser engine changes from ${fmt(win.start)} to ${fmt(last)} ${year} where AI meets the web platform: feature flags, ChromeStatus entries, engine commits and standards positions, each linked to its primary source."
date: ${ymd(win.end)}T07:00:00Z
week: "${win.id}"
window_start: "${ymd(win.start)}"
window_end: "${ymd(last)}"
# Filled in by the weekly routine (or by hand) before the PR is merged:
# summary paragraphs go in the body below; highlights pick entries by key.
# highlights:
#   - key: "chromium:flag:WebMCP"
#     note: "Why this matters, in one or two sentences."
highlights: []
---
`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const runDate = args.runDate ? new Date(`${args.runDate}T12:00:00Z`) : new Date();
  const win = reportWindow(runDate, args.week);
  const topics = compileTopics(JSON.parse(fs.readFileSync(path.join(DATA_DIR, "topics.json"), "utf8")));
  const notes = [];
  const entries = [];
  const snapshots = [];
  const counts = {};

  await Promise.all(ENGINES.map(async (engine) => {
    try {
      const r = await collectEngine(engine, win, notes);
      entries.push(...r.entries);
      snapshots.push(r.snapshot);
      counts[engine.id] = { flags: Object.keys(r.flags).length, changes: r.entries.length };
    } catch (e) {
      notes.push(`${engine.label}: flag file not read (${e.message}).`);
    }
  }));

  try {
    const cs = await collectChromeStatus(win);
    entries.push(...cs);
    counts.chromestatus = { changes: cs.length };
  } catch (e) { notes.push(`ChromeStatus: not read (${e.message}).`); }

  // A commit is kept when its title reads as a new web feature, or when it hits a
  // high-weight topic and is not a refactor (Ladybird is porting LibWeb to Rust,
  // which produces hundreds of "Port X to Rust" commits a week).
  const refactor = /\b(port|ports|ported|rust|move|moves|keep|keeps|refactor|clean ?up|rename|tests?|share|reorganize)\b/i;
  const commitMatters = (t) => !refactor.test(t) && (looksLikeFeatureCommit(t) || scoreEntry(topics, t).score >= 3);
  const projects = [
    { id: "ladybird", label: "Ladybird", repo: "LadybirdBrowser/ladybird", branch: "master",
      filter: (t) => /^LibWeb|^LibJS|^LibWasm|^RequestServer|^WebContent/i.test(t) && commitMatters(t) },
    { id: "servo", label: "Servo", repo: "servo/servo", branch: "main",
      filter: (t) => !/^(build|chore|deps|ci|wpt)\b|bump |update .* to /i.test(t) && commitMatters(t) },
  ];
  await Promise.all(projects.map(async (p) => {
    if (!TOKEN) { notes.push(`${p.label}: skipped, the GitHub API needs GITHUB_TOKEN.`); return; }
    try {
      const r = await collectCommits(win, p);
      entries.push(...r.entries);
      counts[p.id] = { commits: r.all, changes: r.entries.length };
      if (r.all >= 5000) notes.push(`${p.label}: stopped at 5000 commits; later commits in the week were not read.`);
    } catch (e) { notes.push(`${p.label}: not read (${e.message}).`); }
  }));
  const positions = [
    { id: "gecko-positions", label: "mozilla/standards-positions", repo: "mozilla/standards-positions" },
    { id: "webkit-positions", label: "WebKit/standards-positions", repo: "WebKit/standards-positions" },
  ];
  await Promise.all(positions.map(async (p) => {
    if (!TOKEN) { notes.push(`${p.label}: skipped, the GitHub API needs GITHUB_TOKEN.`); return; }
    try {
      const r = await collectPositions(win, p);
      entries.push(...r);
      counts[p.id] = { changes: r.length };
    } catch (e) { notes.push(`${p.label}: not read (${e.message}).`); }
  }));

  const code = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "code.json"), "utf8"));
  if (!TOKEN) notes.push("WebKit, Gecko and Chromium commits and AI library releases: skipped, the GitHub API needs GITHUB_TOKEN.");
  else {
    await Promise.all([
      ...code.browsers.map(async (src) => {
        try {
          const r = await collectBrowserCommits(win, src, topics);
          entries.push(...r.entries);
          counts[`${src.engine}-commits`] = { commits: r.read, changes: r.entries.length };
        } catch (e) { notes.push(`${src.label} commits: not read (${e.message}).`); }
      }),
      ...code.libraries.map(async (lib) => {
        try {
          const r = await collectLibrary(win, lib);
          entries.push(...r);
          counts.libraries = { changes: (counts.libraries?.changes || 0) + r.length };
        } catch (e) { notes.push(`${lib.label}: not read (${e.message}).`); }
      }),
    ]);
  }

  const w3c = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "w3c.json"), "utf8"));
  const topicWeight = new Map(topics.topics.map((t) => [t.id, t.weight]));
  const w3cEntries = [];
  if (!TOKEN) notes.push("W3C GitHub repositories: skipped, the GitHub API needs GITHUB_TOKEN.");
  const venues = [...(TOKEN ? w3c.repos : []), ...w3c.lists];
  for (let i = 0; i < venues.length; i += 6) {
    const batch = await Promise.allSettled(venues.slice(i, i + 6).map((src) => (src.repo ? collectW3cRepo(win, src) : collectW3cList(win, src))));
    batch.forEach((r, j) => {
      const src = venues[i + j];
      if (r.status === "fulfilled") w3cEntries.push(...r.value);
      else notes.push(`W3C ${src.repo || src.list}: not read (${r.reason.message}).`);
    });
  }
  // Broad venues keep only threads that match a topic; focused ones carry their own.
  const kept = w3cEntries.filter((e) => !e.matched_only || scoreEntry(topics, e.name, e.components?.join(" ")).score > 0);
  counts.w3c = { threads: w3cEntries.length, changes: kept.length };
  entries.push(...kept);

  const today = ymd(new Date());
  const ledger = loadJson(LEDGER, {});
  // Collecting an older week must not replace newer snapshots, and "still defined"
  // is judged against the newest flag files rather than that week's.
  const newest = snapshots.map((x) => {
    const saved = loadJson(path.join(SNAP_DIR, `${x.engine}.json`), null);
    return saved?.window_end > x.window_end ? saved : x;
  });
  const backfill = newest.some((x, i) => x !== snapshots[i]);
  if (backfill) notes.push(`This week was collected later, on ${today}. ChromeStatus records only the latest edit to an entry, so entries edited again since then are missing, and labels and statuses on issues are as they were on that date.`);
  const current = new Map(newest.map((x) => [x.engine, x.flags]));
  const defined = (key) => { const m = /^(chromium|webkit|gecko):flag:(.+)$/.exec(key); return !m || !!current.get(m[1])?.[m[2]]; };
  for (const e of entries) {
    Object.assign(e, scoreEntry(topics, e.name, e.title, e.description, (e.components || []).join(" ")));
    for (const id of e.forced_topics || []) {
      if (!e.topics.includes(id)) e.topics.push(id);
      e.score = Math.max(e.score, topicWeight.get(id) || 1);
    }
    delete e.forced_topics; delete e.matched_only;
    const l = ledger[e.key] || { first_seen: today };
    // A removed flag was last verified by the snapshot before it went.
    const verified = defined(e.key) ? today : backfill ? ymd(new Date(win.end - 86400000)) : today;
    if (!l.last_verified || verified > l.last_verified) l.last_verified = verified;
    if (!l.last_week || win.id > l.last_week) l.last_week = win.id;
    ledger[e.key] = l;
    e.first_seen = l.first_seen;
  }
  for (const [key, l] of Object.entries(ledger)) {
    if (/^(chromium|webkit|gecko):flag:/.test(key) && defined(key)) l.last_verified = today;
  }
  entries.sort((a, b) => b.score - a.score || a.engine.localeCompare(b.engine) || a.name.localeCompare(b.name));

  const week = {
    week: win.id,
    window_start: ymd(win.start),
    window_end: ymd(new Date(win.end - 86400000)),
    generated_at: new Date().toISOString(),
    counts,
    notes,
    entries,
  };

  const relevant = entries.filter((e) => e.score > 0).length;
  console.log(`${win.id} (${week.window_start} to ${week.window_end}): ${entries.length} entries, ${relevant} matched a topic`);
  for (const n of notes) console.log(`  note: ${n}`);
  if (args.dryRun) {
    for (const e of entries.filter((x) => x.score > 0)) console.log(`  [${e.topics.join(",")}] ${e.engine} ${e.kind} ${e.name}`);
    return;
  }

  writeJson(path.join(WEEKS_DIR, `${win.id}.json`), week);
  writeJson(LEDGER, Object.fromEntries(Object.entries(ledger).sort(([a], [b]) => a.localeCompare(b))));
  for (const s of newest) writeJson(path.join(SNAP_DIR, `${s.engine}.json`), s);
  const page = path.join(CONTENT_DIR, `${win.id}.md`);
  if (!fs.existsSync(page)) { fs.mkdirSync(CONTENT_DIR, { recursive: true }); fs.writeFileSync(page, pageStub(win)); }
  console.log(`wrote data/browserchanges/weeks/${win.id}.json and content/browser-changes/${win.id}.md`);
}

main().catch((e) => { console.error(e); process.exit(1); });
