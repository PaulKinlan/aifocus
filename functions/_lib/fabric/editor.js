// In-page essay editing for the site's author (assets/js/essay-editor.js).
//
// Git stays the source: saving stores a Fabric pull request and opens it on
// GitHub from the deployed commit. Nothing is published until that is merged.

import { mutateFabricPr } from "./admin.js";
import { applyChanges, loadManifest } from "./source.js";
import { bodyOffset, uniqueChange } from "./suggest.js";

const MAX_EDITS = 100;
const MAX_NOTE_CHARS = 500;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Leave out the lines at both ends that an edit didn't change, so that a
// whole-essay edit gives a small diff.
function trimEdit({ start, old, new: text }) {
  const before = old.split("\n");
  const after = text.split("\n");
  let head = 0;
  while (head < before.length - 1 && head < after.length - 1 && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head - 1 &&
    tail < after.length - head - 1 &&
    before.at(-1 - tail) === after.at(-1 - tail)
  ) {
    tail++;
  }
  return {
    start: start + before.slice(0, head).reduce((n, line) => n + line.length + 1, 0),
    old: before.slice(head, before.length - tail).join("\n"),
    new: after.slice(head, after.length - tail).join("\n"),
  };
}

// `edits` are [{ start, old, new }], with `start` counted from the end of the
// front matter. Applied from the last to the first, so that the offsets of
// earlier ones stay right.
export function editsToChanges(path, source, edits) {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > MAX_EDITS) {
    fail(400, `Send 1 to ${MAX_EDITS} edits`);
  }
  for (const edit of edits) {
    if (!Number.isInteger(edit?.start) || edit.start < 0 || typeof edit.old !== "string" || typeof edit.new !== "string") {
      fail(400, "Each edit needs `start`, `old` and `new`");
    }
  }
  const floor = bodyOffset(source);
  const ordered = [...edits].sort((a, b) => b.start - a.start);
  let current = source;
  let limit = source.length;
  const changes = [];
  for (const edit of ordered) {
    const at = floor + edit.start;
    if (at + edit.old.length > limit) fail(400, "Edits can't overlap");
    limit = at;
    if (source.slice(at, at + edit.old.length) !== edit.old) {
      fail(409, "The essay has changed since you opened it. Reload the page to continue with your draft.");
    }
    if (edit.old === edit.new) continue;
    const small = trimEdit(edit);
    const start = floor + small.start;
    const end = start + small.old.length;
    changes.push(uniqueChange(path, current, start, end, small.new, floor));
    current = current.slice(0, start) + small.new + current.slice(end);
  }
  if (changes.length === 0) fail(400, "Nothing was changed");
  return changes;
}

export async function saveEssayEdits({ env, origin, page, essay, user, edits, note, fetchImpl = fetch }) {
  const db = env.READER_DB;
  const changes = editsToChanges(essay.path, essay.source, edits);
  const manifest = await loadManifest(env, origin);
  if (!manifest) fail(503, "Fabric manifest unavailable");
  const { patchText } = await applyChanges(changes, async () => essay.source, manifest);

  const said = String(note ?? "").trim().slice(0, MAX_NOTE_CHARS);
  const now = Date.now();
  const inserted = await db
    .prepare(
      `INSERT INTO fabric_pull_requests
       (code, scope, base_version, note, changes_json, patch_text, status, screen, created_at, updated_at)
       VALUES (?, '/', ?, ?, ?, ?, 'open', 'safe', ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      manifest.version,
      `Edit ${page}${said ? `: ${said}` : ""}\n\nWritten by the author in the page editor.`,
      JSON.stringify(changes),
      patchText,
      now,
      now,
    )
    .run();
  const id = inserted?.meta?.last_row_id;

  const action = env?.ARTIFACTS ? "merge_git" : "github_pr";
  const opened = await mutateFabricPr({
    db,
    env,
    origin,
    actor: `author:${user.id}`,
    id,
    action,
    fetchImpl,
  });
  // The edit is stored either way, and /admin/#fabric can merge it later.
  return opened.ok
    ? {
        id,
        commit: opened.commit || null,
        shortCommit: opened.shortCommit || null,
        branch: opened.branch || null,
        githubPrUrl: opened.githubPrUrl || null,
      }
    : { id, commit: null, githubPrUrl: null, error: opened.error };
}
