// tools/browser-changes/lib.mjs - pure functions for the weekly browser changes
// report: feature-flag file parsers for Chromium, WebKit and Gecko, the snapshot
// diff, topic scoring and the reporting window. No network and no file access
// here, so tests/browser-changes.test.mjs can drive every function directly.

// ---------------------------------------------------------------- window

/** Monday 00:00 UTC of the ISO week that contains `d`. */
export function mondayOf(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
  t.setUTCDate(t.getUTCDate() - dow);
  return t;
}

/** ISO 8601 week id, lower case: "2026-w51". */
export function isoWeekId(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dow + 3); // Thursday decides the year
  const year = t.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((t - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-w${String(week).padStart(2, "0")}`;
}

/**
 * The report covers the last complete ISO week before `runDate`:
 * start = Monday 00:00 UTC, end = the following Monday 00:00 UTC (exclusive).
 * `week` names a specific week instead ("2026-w51").
 */
export function reportWindow(runDate, week) {
  let start;
  if (week) {
    const m = /^(\d{4})-w(\d{2})$/i.exec(week);
    if (!m) throw new Error(`bad week id ${week}`);
    const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
    start = mondayOf(jan4);
    start.setUTCDate(start.getUTCDate() + (Number(m[2]) - 1) * 7);
  } else {
    start = mondayOf(runDate);
    start.setUTCDate(start.getUTCDate() - 7);
  }
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  return { id: isoWeekId(start), start, end };
}

export const ymd = (d) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------- parsers

/**
 * Split the `data: [ ... ]` array of Chromium's runtime_enabled_features.json5
 * into its top-level `{ ... }` entries without a JSON5 parser: count braces
 * outside strings and comments. Returns [{ text, line }] where line is 1-based.
 */
function json5Blocks(src) {
  const start = src.indexOf("data:");
  if (start < 0) throw new Error("runtime_enabled_features.json5: no data array");
  const blocks = [];
  let depth = 0, blockStart = -1, line = 1, blockLine = 0;
  for (let i = 0; i < start; i++) if (src[i] === "\n") line++;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "\n") { line++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; line++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      for (let j = i; j < e; j++) if (src[j] === "\n") line++;
      i = e + 1; continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c) { if (src[i] === "\\") i++; i++; }
      continue;
    }
    if (c === "{") { if (depth === 0) { blockStart = i; blockLine = line; } depth++; }
    else if (c === "}") { depth--; if (depth === 0 && blockStart >= 0) { blocks.push({ text: src.slice(blockStart, i + 1), line: blockLine }); blockStart = -1; } }
    else if (c === "]" && depth === 0) break;
  }
  return blocks;
}

function chromiumStatus(block) {
  const s = /\bstatus:\s*"([^"]*)"/.exec(block);
  if (s) return s[1] || "none";
  const o = /\bstatus:\s*\{([^}]*)\}/.exec(block);
  if (!o) return "none";
  const parts = [...o[1].matchAll(/"([^"]+)":\s*"([^"]*)"/g)];
  const byValue = new Map();
  for (const [, platform, value] of parts) {
    const v = value || "none";
    if (!byValue.has(v)) byValue.set(v, []);
    byValue.get(v).push(platform);
  }
  return [...byValue.entries()].map(([v, ps]) => `${v} (${ps.join(", ")})`).join("; ");
}

/** Chromium runtime_enabled_features.json5 -> { name: { status, description, line, origin_trial } } */
export function parseChromium(src) {
  const flags = {};
  for (const { text, line } of json5Blocks(src)) {
    // The entry's name is its first top-level name: field; nested objects such as
    // `status: {...}` never carry one.
    const name = /\bname:\s*"([^"]+)"/.exec(text);
    if (!name) continue;
    const comments = [...text.matchAll(/^\s*\/\/\s?(.*)$/gm)].map((m) => m[1].trim()).filter((c) => !/^TODO|^crbug|^https?:/i.test(c));
    const ot = /\borigin_trial_feature_name:\s*"([^"]+)"/.exec(text);
    const nameLine = line + text.slice(0, name.index).split("\n").length - 1;
    flags[name[1]] = {
      status: chromiumStatus(text),
      description: comments.join(" ").slice(0, 400),
      line: nameLine,
      ...(ot ? { origin_trial: ot[1] } : {}),
    };
  }
  if (Object.keys(flags).length < 200) throw new Error(`runtime_enabled_features.json5: only ${Object.keys(flags).length} entries parsed`);
  return flags;
}

const unquote = (s) => s.trim().replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"');

/** WebKit UnifiedWebPreferences.yaml -> { Key: { status, description, category, line } } */
export function parseWebKit(src) {
  const flags = {};
  const lines = src.split("\n");
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const top = /^([A-Za-z0-9_]+):\s*$/.exec(l);
    if (top) { cur = flags[top[1]] = { status: "none", description: "", line: i + 1 }; continue; }
    if (!cur || !/^ {2}\S/.test(l)) continue;
    const f = /^ {2}([A-Za-z]+):\s*(.*)$/.exec(l);
    if (!f) continue;
    const [, key, value] = f;
    if (key === "status") cur.status = value.trim();
    else if (key === "humanReadableName") cur.title = unquote(value);
    else if (key === "humanReadableDescription") cur.description = unquote(value);
    else if (key === "category") cur.category = value.trim();
  }
  if (Object.keys(flags).length < 200) throw new Error(`UnifiedWebPreferences.yaml: only ${Object.keys(flags).length} entries parsed`);
  return flags;
}

/** Statuses that mean a WebKit preference is an embedder or internal switch, not a web feature. */
export const WEBKIT_NON_WEB = new Set(["embedder", "internal"]);

function geckoStatus(raw) {
  const v = raw.trim();
  if (v === "true") return "enabled";
  if (v === "false") return "disabled";
  if (v === "@IS_NIGHTLY_BUILD@") return "nightly";
  if (v === "@IS_EARLY_BETA_OR_EARLIER@") return "early beta";
  if (v === "@IS_NOT_RELEASE_OR_BETA@") return "nightly and dev edition";
  return v || "none";
}

/**
 * Gecko StaticPrefList.yaml -> { "dom.foo.enabled": { status, description, line } }
 * Only boolean `*.enabled` prefs, which is how Gecko gates web features. When the
 * value sits inside #if blocks, every branch is kept: "enabled (#ifdef NIGHTLY_BUILD); disabled".
 */
export function parseGecko(src) {
  const flags = {};
  const lines = src.split("\n");
  let comment = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m = /^- name:\s*(\S+)\s*$/.exec(l);
    if (!m) {
      if (/^#(?!if|else|endif|elif)/.test(l)) comment.push(l.replace(/^#\s?/, "").trim());
      else if (l.trim() === "") comment = [];
      continue;
    }
    const name = m[1];
    const desc = comment.filter((c) => c && !/^-{3,}/.test(c)).join(" ").slice(0, 400);
    comment = [];
    if (!name.endsWith(".enabled")) continue;
    const values = [];
    let cond = null, type = null;
    for (let j = i + 1; j < lines.length && !/^- name:/.test(lines[j]); j++) {
      const lj = lines[j];
      const c = /^#(if\S*|elif)\s*(.*)$/.exec(lj);
      if (c) { cond = `#${c[1]} ${c[2]}`.trim(); continue; }
      if (/^#else/.test(lj)) { cond = "#else"; continue; }
      if (/^#endif/.test(lj)) { cond = null; continue; }
      const t = /^ {2}type:\s*(\S+)/.exec(lj);
      if (t) type = t[1];
      const v = /^ {2}value:\s*(.*)$/.exec(lj);
      if (v) values.push(cond ? `${geckoStatus(v[1])} (${cond})` : geckoStatus(v[1]));
    }
    if (type && type !== "bool" && type !== "RelaxedAtomicBool" && type !== "AtomicBool") continue;
    flags[name] = { status: values.join("; ") || "none", description: desc, line: i + 1 };
  }
  if (Object.keys(flags).length < 100) throw new Error(`StaticPrefList.yaml: only ${Object.keys(flags).length} entries parsed`);
  return flags;
}

// ---------------------------------------------------------------- diff

/** Compare two { name: {status, ...} } maps. */
export function diffFlags(before, after) {
  const changes = [];
  for (const [name, a] of Object.entries(after)) {
    const b = before[name];
    if (!b) changes.push({ kind: "flag-added", name, status_after: a.status, flag: a });
    else if (b.status !== a.status) changes.push({ kind: "flag-status", name, status_before: b.status, status_after: a.status, flag: a });
  }
  for (const [name, b] of Object.entries(before)) {
    if (!after[name]) changes.push({ kind: "flag-removed", name, status_before: b.status, flag: b });
  }
  return changes;
}

// ---------------------------------------------------------------- scoring

/** Split CamelCase and dotted identifiers into words so "AIPromptAPIParams" matches "prompt api". */
export function searchText(...parts) {
  return parts
    .filter(Boolean)
    .join(" ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[._]/g, " ")
    .toLowerCase();
}

function keywordRegex(k) {
  const esc = k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s_-]*");
  const pre = /^\w/.test(k) ? "\\b" : "";
  const post = /\w$/.test(k) ? "s?\\b" : "";
  return new RegExp(pre + esc + post, "i");
}

/** Compile topics.json once. */
export function compileTopics(config) {
  return {
    ignore: (config.ignore_phrases || []).map((p) => keywordRegex(p)),
    topics: config.topics.map((t) => ({
      ...t,
      res: t.keywords.map((k) => [k, keywordRegex(k)]),
      // Long single-token keywords also match inside run-together identifiers:
      // "sethtml" in "SetHTMLCanRunScripts". Short ones would over-match ("coop" in "cooperative").
      squashed: t.keywords.filter((k) => !/\s/.test(k) && k.replace(/[^a-z0-9]/gi, "").length >= 7).map((k) => [k, k.toLowerCase().replace(/[^a-z0-9]/g, "")]),
    })),
  };
}

/**
 * Score one entry. Both the raw text and a CamelCase-split copy are searched,
 * so "ConnectionAllowlist" and "Connection-Allowlist" both match. Returns
 * { score, topics: [ids], matched: [keywords] }.
 */
export function scoreEntry(compiled, ...parts) {
  let text = parts.filter(Boolean).join(" ") + " \n " + searchText(...parts);
  for (const re of compiled.ignore) text = text.replace(new RegExp(re.source, "gi"), " ");
  const squashed = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  let score = 0;
  const topics = [], matched = [];
  for (const t of compiled.topics) {
    const hits = [...t.res.filter(([, re]) => re.test(text)).map(([k]) => k), ...t.squashed.filter(([, s]) => squashed.includes(s)).map(([k]) => k)];
    if (hits.length) { topics.push(t.id); matched.push(...hits); score = Math.max(score, t.weight); }
  }
  return { score, topics, matched: [...new Set(matched)] };
}

// ---------------------------------------------------------------- commit messages

/** Pull primary-source links out of a Chromium commit message. */
export function chromiumCommitLinks(message) {
  const links = [];
  const review = /^Reviewed-on:\s*(https:\/\/chromium-review\.googlesource\.com\/\S+)/m.exec(message);
  if (review) links.push({ label: "code review", href: review[1] });
  for (const m of message.matchAll(/^(?:Bug|Fixed):\s*(.+)$/gm)) {
    for (const id of m[1].split(/[,\s]+/)) {
      const n = /^(?:chromium:|b:)?(\d{5,})$/.exec(id.trim());
      if (n) links.push({ label: `crbug ${n[1]}`, href: `https://crbug.com/${n[1]}` });
    }
  }
  return links;
}

/** Ladybird/Servo commit titles that read as a new or changed web feature. */
export function looksLikeFeatureCommit(title) {
  return /\b(implement|add(?:s|ed)? support|support for|initial support|expose|ship|enable)\b/i.test(title);
}

// ---------------------------------------------------------------- W3C mailing lists

export function decodeEntities(s) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : named[name.toLowerCase()] ?? m);
}

/** hypermail "by date" index -> [{ subject, author, date: "YYYY-MM-DD", href }]. */
export function parseMailIndex(html, baseUrl) {
  const out = [];
  let date = null;
  for (const m of html.matchAll(/<h2[^>]*class="heading"[^>]*>([^<]*)<\/h2>|<li><a id="msg\d+" href="(\d+\.html)">([\s\S]*?)<\/a>\s*<span class="messages-list-author">([\s\S]*?)<\/span>/g)) {
    if (m[1] !== undefined) {
      const d = new Date(`${m[1].replace(/^\s*\w+,\s*/, "").trim()} UTC`);
      date = Number.isNaN(d.getTime()) ? null : ymd(d);
    } else if (date) {
      const clean = (s) => decodeEntities(s).replace(/\s+/g, " ").trim();
      out.push({ subject: clean(m[3]), author: clean(m[4]), date, href: new URL(m[2], baseUrl).href });
    }
  }
  return out;
}

/** Subject without Re:/Fwd: prefixes, so replies group with the message they answer. */
export const threadSubject = (s) => s.replace(/^(?:\s*(?:re|fwd?|aw)\s*:|\s*\(fwd\))+/i, "").replace(/\s+/g, " ").trim();

/** Calendar notices, digests of GitHub activity already read directly, and calls for papers. */
export const isMailNoise = (s) => /weekly github digest|event (?:invitation|cancell?ed|updated)|cancell?(?:ed|ing)\b|\[?cfp\b|cfp\]|call for papers|\bregrets\b/i.test(s);

// ---------------------------------------------------------------- commits and releases by source path

/** Commit title without the reviewer list and landing marks that Gecko and squash merges add. */
export function commitTitle(message) {
  return message.split("\n")[0].replace(/\s+r[=?][\w,.\-#!* ]*$/i, "").replace(/\s+\(#\d+\)$/, "").trim();
}

/** Titles about tests, refactoring, dependency rolls and metrics, which change nothing a page can observe. */
export function isHousekeeping(title) {
  return /^(revert|reland|roll|unreviewed|chore|ci|docs?|test|style|build)\b|\b(tests?|garden|gardening|gardener|flaky|refactor\w*|renam\w+|clean-? ?up|cleanup|unused|redundant|obsolete|migrat\w+|telemetry|histograms?|metrics|UMA|OWNERS|typo|jni_zero|build ?fix|fix (the )?build|port \w+ to|extract \w+|move \w+ (to|into|out)|isolatedCopy|submodule|bump|version bump|lint|clang|compiler warnings?|static analysis|safer ?cpp|smart pointers?|(browser|unit|interactive_?ui|ui)_?tests?|boilerplate|protos?|mojom_core|ruff)\b|^(\[[^\]]*\]\s*)*(record|log|count)\b|operator==|\btest_\w+|\w+Test\b/i.test(title);
}

/** The prose of a commit message: no title, trailers, file lists or markup. Not used for scoring. */
export function messageBody(message, max = 320) {
  const text = String(message || "").replace(/\r/g, "").split("\n").slice(1)
    .filter((l) => !/^\s*(?:[A-Z][\w-]*-(?:Id|by|Url|Position|Commit|Commit-[\w-]+|Submit|Queue|Size|Revision|RevId)\b.*|(?:Bug|Fixed|Test|Tests|Change-Id|Canonical link|Reviewed by|rdar|\*|#|https?:).*)$/i.test(l)).join(" ")
    .replace(/<!--[\s\S]*?-->/g, " ").replace(/<?[\w.+-]+@[\w-]+\.[\w.-]+>?/g, " ").replace(/\S*PiperOrigin-RevId: \d+/g, " ").replace(/\((?:\w+::)+[^)]*\):?/g, " ")
    .replace(/#{2,}\s*(?:Description|Summary|Motivation(?: and Context)?)|[`*]|-{3,}/g, " ").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

/** True when a commit title from a mostly native library is about its web build. */
export function mentionsWeb(title) {
  return /\b(web|webgpu|wasm|webassembly|webnn|js|javascript|typescript|browsers?|npm|opfs|cross-origin storage)\b|\.js\b/i.test(title);
}

/**
 * Merge the commits of one change: Gecko lands a bug in several parts, and all
 * engines revert and reland. Input is newest first. Reverted work is dropped
 * unless it landed again later. Returns [{ id, title, commits }], newest first.
 */
export function groupCommits(commits) {
  const groups = new Map();
  const reverted = new Set();
  for (const c of commits) {
    const title = commitTitle(c.message);
    const revert = /^[^a-z"]*revert(?:ed)?\s+"(.+?)(?:"|$)/i.exec(title);
    if (revert) { reverted.add(commitTitle(revert[1])); continue; }
    if (reverted.has(title)) continue;
    const bug = /^bug (\d+)\b\s*[-:,]?\s*(.*)$/i.exec(title);
    const id = bug ? `bug:${bug[1]}` : `commit:${c.sha}`;
    const text = bug ? bug[2].replace(/^part \d+\s*[-:.]?\s*/i, "") : title;
    if (!groups.has(id)) groups.set(id, { id, bug: bug?.[1] || null, title: text, titles: [], commits: [] });
    const g = groups.get(id);
    if (g.titles.includes(text)) continue; // a reland of the same part
    g.titles.push(text);
    g.commits.push(c);
  }
  return [...groups.values()];
}
