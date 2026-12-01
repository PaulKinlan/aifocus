import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function readPublishedPostSlugs() {
  const postsDir = path.join(root, "content/posts");
  const slugs = new Set();
  for (const name of fs.readdirSync(postsDir)) {
    if (!name.endsWith(".md") || name === "_index.md") continue;
    const raw = fs.readFileSync(path.join(postsDir, name), "utf8");
    const fmMatch = raw.match(/^---\n([\s\S]*?)\n---/);
    if (!fmMatch) continue;
    const fm = fmMatch[1];
    if (/^draft:\s*true\b/m.test(fm)) continue;
    const slugMatch = fm.match(/^slug:\s*"?([^"\n]+)"?/m);
    const slug = slugMatch ? slugMatch[1].trim() : name.replace(/\.md$/, "");
    slugs.add(`/${slug}/`);
  }
  return slugs;
}

test("data/explorations.json contains 26 well-formed prototypes without anthropomorphism", () => {
  const dataPath = path.join(root, "data/explorations.json");
  const items = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  assert.equal(Array.isArray(items), true);
  assert.equal(items.length, 26);

  const validStatuses = new Set(["Live", "Next Candidate", "Logged"]);
  const seenSlugs = new Set();
  const publishedSlugs = readPublishedPostSlugs();
  const bannedTerms = /\b(thinks|believes|knows|understands|wants|learns|remembers)\b/i;

  for (const item of items) {
    assert.ok(item.slug && !seenSlugs.has(item.slug), `Unique slug required: ${item.slug}`);
    seenSlugs.add(item.slug);
    assert.ok(item.name && item.layer && item.problem && item.mvp);
    assert.ok(validStatuses.has(item.status), `Invalid status on ${item.slug}: ${item.status}`);
    assert.ok(Array.isArray(item.primitives) && item.primitives.length >= 2);
    assert.equal(bannedTerms.test(`${item.problem} ${item.mvp}`), false, `Anthropomorphic term in ${item.slug}`);

    for (const post of item.relatedPosts || []) {
      assert.ok(
        publishedSlugs.has(post.href),
        `Unknown or draft post href in ${item.slug}: ${post.href}`,
      );
    }
  }
});

test("exploration-matrix client script stays compact and free of innerHTML", () => {
  const scriptPath = path.join(root, "static/js/exploration-matrix.js");
  const src = fs.readFileSync(scriptPath, "utf8");
  assert.ok(src.length < 4096);
  assert.equal(/\binnerHTML\b/.test(src), false);
});
