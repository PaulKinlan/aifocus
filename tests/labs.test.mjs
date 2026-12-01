import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const BANNED_TERMS = /\b(thinks|believes|knows|understands|wants|learns|remembers)\b/i;

const EXPECTED_TRACKS = [
  "browser-containment",
  "reactive-prompts",
  "hypermedia-and-islands",
  "delegated-authority",
  "web-protocols",
  "local-compute",
  "agent-meshes",
  "platform-observability",
];

test("content/labs and archetypes/labs.md define 8 nested tracks and all 26 non-draft labs with hypotheses", () => {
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
  }

  const explorations = JSON.parse(fs.readFileSync(path.join(root, "data/explorations.json"), "utf8"));
  assert.equal(explorations.length, 26);

  for (const item of explorations) {
    assert.ok(item.track && EXPECTED_TRACKS.includes(item.track), `Valid track required on ${item.slug}`);
    assert.equal(item.labPath, `/labs/${item.track}/${item.slug}/`);
    const labFile = path.join(root, "content/labs", item.track, `${item.slug}.md`);
    assert.equal(fs.existsSync(labFile), true, `Missing content/labs/${item.track}/${item.slug}.md`);

    const raw = fs.readFileSync(labFile, "utf8");
    assert.match(raw, /^draft:\s*false\b/m, `content/labs/${item.track}/${item.slug}.md must be draft: false`);
    for (const required of ["inspiration_posts:", "hypothesis:", "claim:", "confirm_signal:", "falsify_signal:", "open_questions:", "iterations:"]) {
      assert.ok(raw.includes(required), `content/labs/${item.track}/${item.slug}.md missing ${required}`);
    }
    assert.equal(BANNED_TERMS.test(raw), false, `Anthropomorphic term in content/labs/${item.track}/${item.slug}.md`);
  }
});

test("static/js/labs-index.js and labs templates follow safety and prose hygiene", () => {
  const scriptPath = path.join(root, "static/js/labs-index.js");
  assert.equal(fs.existsSync(scriptPath), true, "static/js/labs-index.js missing");
  const src = fs.readFileSync(scriptPath, "utf8");
  assert.ok(src.length < 4096, "static/js/labs-index.js must remain under 4096 bytes");
  assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(src), false);

  const pageLayout = fs.readFileSync(path.join(root, "layouts/labs/page.html"), "utf8");
  assert.equal(/<aside\b/i.test(pageLayout), false, "layouts/labs/page.html must not use <aside> inside <article> (collides with theme float rule)");
});

test("built /labs/ section renders 8 tracks + 26 nested labs while staying completely isolated from root feeds, homepage, and authors", (t) => {
  const publicDir = path.join(root, "public");
  if (!fs.existsSync(publicDir)) {
    t.skip("public/ does not exist yet (run npm run build first)");
    return;
  }

  const explorations = JSON.parse(fs.readFileSync(path.join(root, "data/explorations.json"), "utf8"));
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
    "reactive-dom-signals-for-prompts",
    "reactive-prompt-rosetta",
    "reactive-prompt-cells",
    "reactive-agent-machines",
    "reactive-goal-ui",
  ]) {
    assert.ok(reactiveHtml.includes(`/labs/reactive-prompts/${slug}/`), `reactive-prompts HTML missing ${slug}`);
    assert.ok(reactiveXml.includes(`/labs/reactive-prompts/${slug}/`), `reactive-prompts RSS missing ${slug}`);
  }

  for (const item of explorations) {
    assert.ok(labsIndexHtml.includes(item.labPath), `/labs/ index missing lab ${item.labPath}`);
    const builtHtmlPath = path.join(publicDir, "labs", item.track, item.slug, "index.html");
    assert.equal(
      fs.existsSync(builtHtmlPath),
      true,
      `Missing built page public/labs/${item.track}/${item.slug}/index.html`,
    );
    const builtHtml = fs.readFileSync(builtHtmlPath, "utf8");
    assert.equal(/:date_(long|medium|short|full)/.test(builtHtml), false, `Unformatted Hugo date token in ${item.labPath}`);
    assert.match(builtHtml, /December 1, 2026/, `Expected formatted human date in ${item.labPath}`);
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
