// Unit tests for tools/browser-changes/lib.mjs: the feature-flag parsers, the
// snapshot diff, topic scoring and the reporting window. No network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  reportWindow, isoWeekId, parseChromium, parseWebKit, parseGecko, diffFlags,
  compileTopics, scoreEntry, chromiumCommitLinks, looksLikeFeatureCommit,
  parseMailIndex, threadSubject, isMailNoise,
  commitTitle, groupCommits, isHousekeeping, mentionsWeb, messageBody,
} from "../tools/browser-changes/lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The parsers refuse files with too few entries (a truncated download must fail
// the run, not publish "every flag was removed"), so fixtures pad with filler.
const pad = (n, make) => Array.from({ length: n }, (_, i) => make(i)).join("\n");

test("reportWindow covers the last complete ISO week before the run", () => {
  const w = reportWindow(new Date("2026-12-23T12:00:00Z"));
  assert.equal(w.id, "2026-w51");
  assert.equal(w.start.toISOString(), "2026-12-14T00:00:00.000Z");
  assert.equal(w.end.toISOString(), "2026-12-21T00:00:00.000Z");
  // A Monday run reports the week that ended the night before.
  assert.equal(reportWindow(new Date("2026-12-28T06:00:00Z")).id, "2026-w52");
  assert.equal(reportWindow(null, "2026-w53").start.toISOString(), "2026-12-28T00:00:00.000Z");
  assert.equal(isoWeekId(new Date("2027-01-03T00:00:00Z")), "2026-w53");
  assert.equal(isoWeekId(new Date("2027-01-04T00:00:00Z")), "2027-w01");
});

test("parseChromium reads names, string and per-platform statuses, comments and line numbers", () => {
  const src = `{
  // header comment
  parameters: { status: { valid_values: ["stable"] } },
  data: [
    {
      // Imperative WebMCP: tools.
      name: "WebMCP",
      status: "experimental",
    },
    {
      name: "AIPromptAPI",
      origin_trial_feature_name: "AIPromptAPI",
      status: {
        "Win": "stable",
        "Mac": "stable",
        "default": "",
      },
    },
${pad(210, (i) => `    { name: "Filler${i}", status: "test" },`)}
  ],
}`;
  const flags = parseChromium(src);
  assert.equal(flags.WebMCP.status, "experimental");
  assert.equal(flags.WebMCP.description, "Imperative WebMCP: tools.");
  assert.equal(flags.WebMCP.line, 7);
  assert.equal(flags.AIPromptAPI.status, "stable (Win, Mac); none (default)");
  assert.equal(flags.AIPromptAPI.origin_trial, "AIPromptAPI");
  assert.equal(flags.Filler0.status, "test");
  assert.throws(() => parseChromium(`{ data: [ { name: "Only" } ] }`), /only 1 entries/);
});

test("parseWebKit reads top-level preferences and their status", () => {
  const src = `# comment
ConnectionAllowlistEnabled:
  type: bool
  status: testable
  category: security
  humanReadableName: "Connection-Allowlist"
  humanReadableDescription: "Enable the \\"Connection-Allowlist\\" header"
  defaultValue:
    WebCore:
      default: false

${pad(210, (i) => `Filler${i}:\n  type: bool\n  status: embedder\n`)}`;
  const flags = parseWebKit(src);
  assert.deepEqual(
    { status: flags.ConnectionAllowlistEnabled.status, title: flags.ConnectionAllowlistEnabled.title, line: flags.ConnectionAllowlistEnabled.line },
    { status: "testable", title: "Connection-Allowlist", line: 2 },
  );
  assert.equal(flags.ConnectionAllowlistEnabled.description, 'Enable the "Connection-Allowlist" header');
  assert.equal(flags.ConnectionAllowlistEnabled.category, "security");
});

test("parseGecko keeps boolean .enabled prefs and every #if branch of their value", () => {
  const src = `# ModelContext API
- name: dom.modelcontext.enabled
  type: bool
  value: false
  mirror: always

# Nightly only.
- name: dom.foo.enabled
  type: RelaxedAtomicBool
#ifdef NIGHTLY_BUILD
  value: true
#else
  value: false
#endif
  mirror: always

- name: dom.some.limit
  type: uint32_t
  value: 10
  mirror: always

- name: layout.bar.enabled
  type: bool
  value: @IS_NIGHTLY_BUILD@
  mirror: always

${pad(110, (i) => `- name: filler.f${i}.enabled\n  type: bool\n  value: true\n  mirror: always\n`)}`;
  const flags = parseGecko(src);
  assert.deepEqual(flags["dom.modelcontext.enabled"], { status: "disabled", description: "ModelContext API", line: 2 });
  assert.equal(flags["dom.foo.enabled"].status, "enabled (#ifdef NIGHTLY_BUILD); disabled (#else)");
  assert.equal(flags["layout.bar.enabled"].status, "nightly");
  assert.equal(flags["dom.some.limit"], undefined);
});

test("diffFlags reports additions, status changes and removals", () => {
  const before = { A: { status: "test" }, B: { status: "experimental" }, C: { status: "stable" } };
  const after = { A: { status: "test" }, B: { status: "stable" }, D: { status: "experimental" } };
  const kinds = diffFlags(before, after).map((c) => `${c.kind}:${c.name}:${c.status_before ?? ""}>${c.status_after ?? ""}`).sort();
  assert.deepEqual(kinds, ["flag-added:D:>experimental", "flag-removed:C:stable>", "flag-status:B:experimental>stable"]);
});

test("scoreEntry matches CamelCase flag names, honours ignore phrases and the shipped topics file", () => {
  const topics = compileTopics(JSON.parse(fs.readFileSync(path.join(root, "data/browserchanges/topics.json"), "utf8")));
  assert.deepEqual(scoreEntry(topics, "AIPromptAPIParams").topics, ["built-in-ai"]);
  assert.ok(scoreEntry(topics, "ConnectionAllowlistEmbeddedEnforcement").topics.includes("sandboxing"));
  assert.ok(scoreEntry(topics, "ResponsiveIframesShrink").topics.includes("embedding"));
  assert.ok(scoreEntry(topics, "dom.modelcontext.enabled").topics.includes("agents"));
  assert.equal(scoreEntry(topics, "UserAgentReduction").score, 0);
  assert.equal(scoreEntry(topics, "Intent to Ship: CSS calc-mix()").score, 0);
  assert.equal(scoreEntry(topics, "LibWeb: Find the current agent cluster").score, 0);
  // Every related link is internal and every topic has a label and keywords.
  const raw = JSON.parse(fs.readFileSync(path.join(root, "data/browserchanges/topics.json"), "utf8"));
  for (const t of raw.topics) {
    assert.ok(t.id && t.label && t.keywords.length, t.id);
    for (const r of t.related || []) assert.match(r.href, /^\/[a-z0-9/-]*\/$/, `${t.id}: ${r.href}`);
  }
});

test("chromiumCommitLinks extracts the code review and bug links", () => {
  const msg = "Add WebMCPv2 flag\n\nBug: 123456789, chromium:98765\nChange-Id: I00\nReviewed-on: https://chromium-review.googlesource.com/c/chromium/src/+/7000001\n";
  assert.deepEqual(chromiumCommitLinks(msg), [
    { label: "code review", href: "https://chromium-review.googlesource.com/c/chromium/src/+/7000001" },
    { label: "crbug 123456789", href: "https://crbug.com/123456789" },
    { label: "crbug 98765", href: "https://crbug.com/98765" },
  ]);
});

test("looksLikeFeatureCommit picks feature work out of commit titles", () => {
  assert.ok(looksLikeFeatureCommit("LibWeb: Implement Document.parseHTMLUnsafe"));
  assert.ok(looksLikeFeatureCommit("script: Add support for CSP sandbox"));
  assert.ok(!looksLikeFeatureCommit("LibWeb: Fix crash in layout"));
});

test("every week page has a data file and every data file a page", () => {
  const weeksDir = path.join(root, "data/browserchanges/weeks");
  const pagesDir = path.join(root, "content/browser-changes");
  const weeks = fs.existsSync(weeksDir) ? fs.readdirSync(weeksDir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)) : [];
  const pages = fs.readdirSync(pagesDir).filter((f) => /^\d{4}-w\d{2}\.md$/.test(f)).map((f) => f.slice(0, -3));
  assert.deepEqual(pages.sort(), weeks.sort());
  for (const w of weeks) {
    const page = fs.readFileSync(path.join(pagesDir, `${w}.md`), "utf8");
    assert.match(page, new RegExp(`^week: "${w}"$`, "m"));
    const data = JSON.parse(fs.readFileSync(path.join(weeksDir, `${w}.json`), "utf8"));
    const keys = new Set(data.entries.map((e) => e.key));
    for (const m of page.matchAll(/^\s*- key: "([^"]+)"/gm)) assert.ok(keys.has(m[1]), `${w}: highlight ${m[1]} is not an entry`);
    const notesFile = path.join(root, "data/browserchanges/notes", `${w}.json`);
    const { title = {}, what = {}, why = {}, brief = {} } = fs.existsSync(notesFile) ? JSON.parse(fs.readFileSync(notesFile, "utf8")) : {};
    for (const map of [title, what, why, brief]) for (const [k, text] of Object.entries(map)) assert.ok(keys.has(k) && text.trim(), `${w}: explanation for ${k} has no entry or no text`);
    assert.deepEqual(Object.keys(what).sort(), Object.keys(why).sort(), `${w}: every explained entry needs both "what" and "why"`);
    assert.deepEqual(Object.keys(brief).filter((k) => why[k]), [], `${w}: an entry is either explained or has a short note`);
    assert.deepEqual(Object.keys(title).sort(), Object.keys(why).sort(), `${w}: every explained entry needs a plain "title"`);
    for (const m of page.matchAll(/^\s*- key: "([^"]+)"/gm)) assert.ok(why[m[1]], `${w}: highlight ${m[1]} does not say why it is important`);
    for (const e of data.entries) assert.ok(e.sources.length && e.sources.every((s) => /^https:\/\//.test(s.href)), `${w}: ${e.key} needs https sources`);
  }
});

test("long keywords match inside run-together identifiers, short ones do not", () => {
  const topics = compileTopics({ topics: [
    { id: "a", label: "a", weight: 3, keywords: ["sethtml"] },
    { id: "b", label: "b", weight: 3, keywords: ["coop"] },
  ] });
  assert.deepEqual(scoreEntry(topics, "SetHTMLCanRunScripts").topics, ["a"]);
  assert.deepEqual(scoreEntry(topics, "CooperativeSchedulingEnabled").topics, []);
});

test("parseMailIndex reads dates, subjects and authors; replies group and noise is dropped", () => {
  const html = `<h2 id="first" class="heading">Tuesday,  8 December 2026</h2>
<ul>
<li><a id="msg6" href="0006.html">Re: Tools &amp; agents</a> <span class="messages-list-author">A &#64; B</span> </li>
</ul>
<h2 class="heading">Monday,  7 December 2026</h2>
<ul>
<li><a id="msg5" href="0005.html">Tools &amp; agents</a> <span class="messages-list-author">C</span> </li>
</ul>`;
  const base = "https://lists.w3.org/Archives/Public/public-x/2026Dec/";
  const list = parseMailIndex(html, base);
  assert.deepEqual(list[0], { subject: "Re: Tools & agents", author: "A @ B", date: "2026-12-08", href: `${base}0006.html` });
  assert.equal(list[1].date, "2026-12-07");
  assert.equal(threadSubject(list[0].subject), threadSubject(list[1].subject));
  assert.equal(threadSubject("(Fwd) Re: Charter"), "Charter");
  for (const s of ["Weekly github digest (WebApps WG specs)", "Event Canceled: Meeting", "Cancelling 2026-12-16 WebAppSec WG meeting.", "[CfP] SoSy 27"]) assert.ok(isMailNoise(s), s);
  assert.ok(!isMailNoise("Minutes of the 8 December Web & AI IG"));
});

test("groupCommits merges the parts of a bug and drops work that was only reverted", () => {
  const c = (sha, message) => ({ sha, message });
  const groups = groupCommits([ // newest first
    c("f", "Bug 2 - Part 2: Ship the thing r=a,b"),
    c("e", "Bug 2 - Part 1: Add the thing r=a"),
    c("d", "Bug 3 - Relanded change r=x"),
    c("c", 'Revert "Bug 3 - Relanded change r=x" for causing failures'),
    c("b", 'Revert "[AI] Broken change"'),
    c("a", "[AI] Broken change"),
    c("9", "Bug 3 - Relanded change r=x"),
  ]);
  assert.deepEqual(groups.map((g) => [g.id, g.commits.map((x) => x.sha)]), [["bug:2", ["f", "e"]], ["bug:3", ["d"]]]);
  assert.equal(groups[0].title, "Ship the thing");
});

test("commit titles lose landing marks; housekeeping and web commits are recognised", () => {
  assert.equal(commitTitle("Bug 1 - Add x. r=dom-reviewers,smaug\n\nbody"), "Bug 1 - Add x.");
  assert.equal(commitTitle("[web] Combine JSPI and Asyncify (#34577)"), "[web] Combine JSPI and Asyncify");
  for (const t of ["Roll optimization-guide from a to b", "[Actor] Add browsertests for x", "Remove unused helper", "jni_zero: Migrate services/"]) assert.ok(isHousekeeping(t), t);
  for (const t of ["WebMCP: Add Tool.execute()", "Connection Allowlists: Block speculative connections to links."]) assert.ok(!isHousekeeping(t), t);
  assert.ok(mentionsWeb("Cache downloaded models in the LiteRT-LM Web SDK."));
  assert.ok(!mentionsWeb("Fix Metal buffer limit"));
});

test("every share link id on a week is unique", () => {
  const dir = path.join(root, "data/browserchanges/weeks");
  for (const f of fs.readdirSync(dir)) {
    const ids = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).entries.map((e) => e.key.toLowerCase().replace(/[^a-z0-9]+/g, "-"));
    assert.equal(new Set(ids).size, ids.length, f);
  }
});

test("messageBody keeps the prose of a commit message and drops trailers and file lists", () => {
  const msg = "Add x\n\nPages can now `do` x.\n\nBug: 123\nChange-Id: Iabc\nReviewed-by: Someone <a@b.c>\nCr-Commit-Position: refs/heads/main@{#1}\n* Source/x.cpp:\n(WebCore::X::y):\nIt is off by default.";
  assert.equal(messageBody(msg), "Pages can now do x. It is off by default.");
  assert.equal(messageBody("Only a title"), "");
  assert.ok(messageBody(`t\n${"word ".repeat(200)}`).length <= 321);
});

test("parseChromium rejects a file cut off inside a block comment", () => {
  assert.throws(
    () => parseChromium('{ data: [\n /* unclosed\n { name: "X", status: "test" } ] }'),
    /comment opened on line 2 is never closed/,
  );
});
