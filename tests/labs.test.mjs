import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const BANNED_TERMS = /\b(thinks|believes|knows|understands|wants|learns|remembers)\b/i;
const HUMAN_DATE_RE = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+202\d\b/;

const EXPECTED_TRACKS = [
  "browser-containment",
  "reactive-prompts",
  "hypermedia-and-islands",
  "delegated-authority",
  "web-protocols",
  "local-compute",
  "agent-meshes",
  "platform-observability",
  "agent-bridges-and-discovery",
  "browser-delivered-vms",
  "malleable-software",
];

function discoverLabs() {
  const labs = [];
  for (const track of EXPECTED_TRACKS) {
    const trackDir = path.join(root, "content/labs", track);
    if (!fs.existsSync(trackDir)) continue;
    for (const entry of fs.readdirSync(trackDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "_index.md") continue;
      const slug = entry.name.slice(0, -3);
      labs.push({
        track,
        slug,
        labPath: `/labs/${track}/${slug}/`,
        filePath: path.join(trackDir, entry.name),
      });
    }
  }
  return labs.sort((a, b) => a.labPath.localeCompare(b.labPath));
}

test("content/labs and archetypes/labs.md define 11 nested tracks and all 58 non-draft labs with hypotheses", () => {
  const indexPath = path.join(root, "content/labs/_index.md");
  const archetypePath = path.join(root, "archetypes/labs.md");
  assert.equal(fs.existsSync(indexPath), true, "content/labs/_index.md missing");
  assert.equal(fs.existsSync(archetypePath), true, "archetypes/labs.md missing");

  const indexSrc = fs.readFileSync(indexPath, "utf8");
  assert.match(indexSrc, /\blist:\s*local\b/, "content/labs/_index.md must set build.list: local cascade");

  const archetypeSrc = fs.readFileSync(archetypePath, "utf8");
  for (const field of [
    "lab_status:",
    "inspiration_posts:",
    "why:",
    "enables:",
    "how_it_works:",
    "glossary:",
    "hypothesis:",
    "claim:",
    "confirm_signal:",
    "falsify_signal:",
    "open_questions:",
    "iterations:",
    "related_labs:",
    "live_url:",
    "repo_url:",
    "graduated_post:",
  ]) {
    assert.ok(archetypeSrc.includes(field), `archetypes/labs.md missing ${field}`);
  }

  for (const track of EXPECTED_TRACKS) {
    const trackIndex = path.join(root, "content/labs", track, "_index.md");
    assert.equal(fs.existsSync(trackIndex), true, `Missing track index content/labs/${track}/_index.md`);
    const trackSrc = fs.readFileSync(trackIndex, "utf8");
    assert.equal(BANNED_TERMS.test(trackSrc), false, `Anthropomorphic term in content/labs/${track}/_index.md`);
    const titleMatch = trackSrc.match(/^title:\s*"([^"]+)"/m);
    assert.ok(titleMatch, `content/labs/${track}/_index.md missing quoted title`);
    assert.equal(/^\d+\.\s/.test(titleMatch[1]), false, `Track title in ${track}/_index.md must not have numeric prefix: ${titleMatch[1]}`);
  }

  const labs = discoverLabs();
  assert.equal(labs.length, 58, `Expected 58 active labs across 11 tracks, found ${labs.length}`);

  for (const item of labs) {
    const raw = fs.readFileSync(item.filePath, "utf8");
    assert.match(raw, /^draft:\s*false\b/m, `content/labs/${item.track}/${item.slug}.md must be draft: false`);
    for (const required of [
      "inspiration_posts:",
      "why:",
      "enables:",
      "how_it_works:",
      "glossary:",
      "hypothesis:",
      "claim:",
      "confirm_signal:",
      "falsify_signal:",
      "open_questions:",
      "iterations:",
    ]) {
      assert.ok(raw.includes(required), `content/labs/${item.track}/${item.slug}.md missing ${required}`);
    }
    const glossaryHrefMatches = raw.match(/href:\s*"https:\/\/[^"]+"/g) || [];
    assert.ok(glossaryHrefMatches.length >= 3, `content/labs/${item.track}/${item.slug}.md must include >= 3 HTTPS glossary links, found ${glossaryHrefMatches.length}`);
    assert.equal(BANNED_TERMS.test(raw), false, `Anthropomorphic term in content/labs/${item.track}/${item.slug}.md`);
  }
});

test("labs client scripts and templates follow safety and prose hygiene", () => {
  const indexScriptPath = path.join(root, "static/js/labs-index.js");
  assert.equal(fs.existsSync(indexScriptPath), true, "static/js/labs-index.js missing");
  const indexSrc = fs.readFileSync(indexScriptPath, "utf8");
  assert.ok(indexSrc.length < 4096, "static/js/labs-index.js must remain under 4096 bytes");
  assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(indexSrc), false);

  const embedScriptPath = path.join(root, "static/js/lab-embed.js");
  assert.equal(fs.existsSync(embedScriptPath), true, "static/js/lab-embed.js missing");
  const embedSrc = fs.readFileSync(embedScriptPath, "utf8");
  assert.ok(embedSrc.length < 2048, "static/js/lab-embed.js must remain under 2048 bytes");
  assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(embedSrc), false);

  const pageLayout = fs.readFileSync(path.join(root, "layouts/labs/page.html"), "utf8");
  assert.equal(/<aside\b/i.test(pageLayout), false, "layouts/labs/page.html must not use <aside> inside <article> (collides with theme float rule)");
});

test("built /labs/ section renders 11 tracks + 58 nested labs while staying completely isolated from root feeds, homepage, and authors", (t) => {
  const publicDir = path.join(root, "public");
  if (!fs.existsSync(publicDir)) {
    t.skip("public/ does not exist yet (run npm run build first)");
    return;
  }

  const labs = discoverLabs();
  assert.equal(labs.length, 58, `Expected 58 active labs across 11 tracks, found ${labs.length}`);
  const labsIndexHtml = fs.readFileSync(path.join(publicDir, "labs/index.html"), "utf8");
  const labsIndexXml = fs.readFileSync(path.join(publicDir, "labs/index.xml"), "utf8");

  for (const track of EXPECTED_TRACKS) {
    assert.equal(
      fs.existsSync(path.join(publicDir, "labs", track, "index.html")),
      true,
      `Missing track HTML public/labs/${track}/index.html`,
    );
    assert.equal(
      fs.existsSync(path.join(publicDir, "labs", track, "index.xml")),
      true,
      `Missing track RSS public/labs/${track}/index.xml`,
    );
    assert.ok(labsIndexHtml.includes(`/labs/${track}/`), `/labs/ index missing link to track /labs/${track}/`);
  }

  assert.match(
    labsIndexXml,
    /<link>https:\/\/aifoc\.us\/labs\/browser-containment\/slice-capability-mesh\/<\/link>/,
    "public/labs/index.xml must list nested lab items",
  );

  const reactiveHtml = fs.readFileSync(path.join(publicDir, "labs/reactive-prompts/index.html"), "utf8");
  const reactiveXml = fs.readFileSync(path.join(publicDir, "labs/reactive-prompts/index.xml"), "utf8");
  for (const slug of [
    "reactive-prompt-rosetta",
    "reactive-prompt-cells",
    "reactive-agent-machines",
    "reactive-goal-ui",
  ]) {
    assert.ok(reactiveHtml.includes(`/labs/reactive-prompts/${slug}/`), `reactive-prompts HTML missing ${slug}`);
    assert.ok(reactiveXml.includes(`/labs/reactive-prompts/${slug}/`), `reactive-prompts RSS missing ${slug}`);
  }

  for (const expectedRel of [
    "labs/reactive-prompts/reactive-dom-signals-for-prompts/index.html",
    "labs/browser-containment/permission-replay-debugger/index.html",
    "labs/hypermedia-and-islands/spec-polyfill-browser/index.html",
    "labs/agent-bridges-and-discovery/acp-context-firewall-lab/index.html",
    "labs/delegated-authority/browser-environment-broker/index.html",
    "labs/web-protocols/malleable-accept-studio/index.html",
    "labs/browser-delivered-vms/unkernel-headless-webmcp-ui/index.html",
    "labs/platform-observability/spec-runtime/index.html",
    "labs/malleable-software/fabric-protocol-lab/index.html",
    "labs/malleable-software/fabric-ewa-runtime/index.html",
    "labs/malleable-software/fabric-smooth-ramp-lab/index.html",
    "labs/malleable-software/fabric-portable-harness-lab/index.html",
    "labs/malleable-software/malleable-extension-studio/index.html",
    "labs/malleable-software/extensible-beats/index.html",
  ]) {
    assert.equal(
      fs.existsSync(path.join(publicDir, expectedRel)),
      true,
      `Missing expected built page public/${expectedRel}`,
    );
  }

  for (const item of labs) {
    assert.ok(labsIndexHtml.includes(item.labPath), `/labs/ index missing lab ${item.labPath}`);
    const builtHtmlPath = path.join(publicDir, "labs", item.track, item.slug, "index.html");
    assert.equal(
      fs.existsSync(builtHtmlPath),
      true,
      `Missing built page public/labs/${item.track}/${item.slug}/index.html`,
    );
    const builtHtml = fs.readFileSync(builtHtmlPath, "utf8");
    assert.equal(/:date_(long|medium|short|full)/.test(builtHtml), false, `Unformatted Hugo date token in ${item.labPath}`);
    assert.match(builtHtml, HUMAN_DATE_RE, `Expected formatted human date in ${item.labPath}`);
    for (const heading of ["Why this matters", "What this opens up", "How the tests work", "Key terms"]) {
      assert.ok(builtHtml.includes(heading), `Built HTML for ${item.labPath} missing section heading: ${heading}`);
    }
    assert.equal(
      fs.existsSync(path.join(publicDir, "labs", item.track, item.slug, "index.md")),
      true,
      `Missing built markdown sibling public/labs/${item.track}/${item.slug}/index.md`,
    );
  }

  // Watertight isolation invariants: no lab tracks or lab pages anywhere in root RSS, JSON index, latest-post, home, or authors entries
  const trackUrlPattern = new RegExp(`/labs/(?:${EXPECTED_TRACKS.join("|")})/`, "i");

  for (const rel of ["index.xml", "authors/paulkinlan/index.xml"]) {
    const content = fs.readFileSync(path.join(publicDir, rel), "utf8");
    assert.equal(
      /<(?:link|guid)[^>]*>[^<]*\/labs\//i.test(content),
      false,
      `Isolation violation: ${rel} must not contain any /labs/ item link or guid`,
    );
  }

  const indexJson = JSON.parse(fs.readFileSync(path.join(publicDir, "index.json"), "utf8"));
  assert.equal(
    (indexJson.articles || []).some((a) => /\/labs\//i.test(a.url || a.permalink || "")),
    false,
    "Isolation violation: index.json must not contain any /labs/ article entry",
  );

  const latestPost = fs.readFileSync(path.join(publicDir, "latest-post.txt"), "utf8").trim();
  assert.equal(
    /^\/labs\//i.test(latestPost),
    false,
    "Isolation violation: latest-post.txt must not point to /labs/",
  );

  const homeHtml = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  assert.equal(
    /<a\s+class=["']?u-url["']?\s+href=["']?\/labs\//i.test(homeHtml),
    false,
    "Isolation violation: index.html must not list any /labs/ post entry",
  );

  for (const rel of ["authors/index.html", "authors/paulkinlan/index.html"]) {
    const content = fs.readFileSync(path.join(publicDir, rel), "utf8");
    assert.equal(
      trackUrlPattern.test(content),
      false,
      `Isolation violation: ${rel} must not contain any /labs/<track>/ entry`,
    );
  }
});
