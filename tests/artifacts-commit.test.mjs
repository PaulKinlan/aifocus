import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitPrToArtifacts } from "../functions/_lib/fabric/artifacts-git.js";
import { mutateFabricPr } from "../functions/_lib/fabric/admin.js";

function git(cwd, args, opts = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: opts.buffer ? undefined : "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    ...opts,
  });
}

function makeBareFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aifocus-art-commit-"));
  const bare = path.join(dir, "repo.git");
  const work = path.join(dir, "work");
  fs.mkdirSync(bare);
  fs.mkdirSync(work);
  git(bare, ["init", "--bare", "--initial-branch=main"]);
  git(work, ["init", "--initial-branch=main"]);
  git(work, ["remote", "add", "origin", bare]);

  // Seed files including a tricky directory/file sort edge case (`a-file.md` vs `a/`)
  // and a binary file under static/images/.
  fs.mkdirSync(path.join(work, "content", "posts"), { recursive: true });
  fs.mkdirSync(path.join(work, "content", "a"), { recursive: true });
  fs.mkdirSync(path.join(work, "static", "images"), { recursive: true });
  fs.writeFileSync(path.join(work, "content", "posts", "hello.md"), "# Hello\n\nThis has a teh typo.\n");
  fs.writeFileSync(path.join(work, "content", "posts", "keep.md"), "# Keep\n\nUntouched.\n");
  fs.writeFileSync(path.join(work, "content", "a-file.md"), "dash comes before slash in git trees\n");
  fs.writeFileSync(path.join(work, "content", "a", "inside.md"), "inside dir a\n");
  fs.writeFileSync(path.join(work, "static", "images", "pixel.bin"), Buffer.from([0, 1, 2, 255, 137, 80, 78, 71]));

  git(work, ["add", "-A"]);
  git(work, ["commit", "-m", "seed"]);
  git(work, ["push", "-u", "origin", "main"]);

  const revoked = [];
  let tokenSeq = 0;

  const repo = {
    // gh#189: the root Worker must dispose the RPC stub returned by
    // env.ARTIFACTS.get(); track it so tests can prove every path does.
    // Real stubs implement Symbol.dispose (the documented disposer), so the
    // fixture uses the same API.
    disposed: 0,
    [Symbol.dispose]() {
      this.disposed += 1;
    },
    async info() {
      return { remote: "https://artifacts.local/git/aifocus/aifocus.git" };
    },
    async log({ ref = "main", limit = 1 } = {}) {
      const out = git(bare, ["log", ref, `-n`, String(limit), "--format=%H"]).trim();
      return out ? out.split("\n").map((hash) => ({ hash })) : [];
    },
    async readFile({ ref = "main", path: relPath }) {
      try {
        const bytes = git(bare, ["show", `${ref}:${relPath}`], { buffer: true });
        return new Blob([bytes]);
      } catch {
        return null;
      }
    },
    async readTree(hash) {
      const out = git(bare, ["ls-tree", hash]).trim();
      if (!out) return [];
      return out.split("\n").map((line) => {
        const [meta, name] = line.split("\t");
        const [mode, type, objHash] = meta.split(" ");
        return { mode, type, hash: objHash, name };
      });
    },
    async createToken(scope, ttl) {
      assert.equal(scope, "write");
      assert.ok(ttl >= 60);
      const id = `tok-${++tokenSeq}`;
      return { id, plaintext: `secret-${id}?expires=999` };
    },
    async revokeToken(id) {
      revoked.push(id);
      return true;
    },
  };

  const receivePackFetch = async (url, init = {}) => {
    assert.match(String(url), /\/git-receive-pack$/);
    const bodyBuf = Buffer.from(init.body);
    const out = execFileSync("git", ["receive-pack", "--stateless-rpc", bare], {
      input: bodyBuf,
      env: process.env,
    });
    return new Response(out, {
      status: 200,
      headers: { "Content-Type": "application/x-git-receive-pack-result" },
    });
  };

  return {
    dir,
    bare,
    revoked,
    repo,
    env: { ARTIFACTS: { async get(name) { assert.equal(name, "aifocus"); return repo; } } },
    fetchImpl: receivePackFetch,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makeEmptyLogFixture() {
  const fx = makeBareFixture();
  fx.repo.log = async () => [];
  return fx;
}

test("commitPrToArtifacts edits, creates nested files, deletes with empty-dir pruning, and passes git fsck --full", async () => {
  const fx = makeBareFixture();
  try {
    // 1. Edit existing file while preserving siblings and binary blob
    const editRes = await commitPrToArtifacts(
      fx.env,
      {
        id: 7,
        note: "Fix typo in hello\n\nTiny wording fix.",
        changes_json: JSON.stringify([
          { path: "content/posts/hello.md", old: "teh typo", new: "the typo" },
        ]),
      },
      null,
      { fetchImpl: fx.fetchImpl },
    );
    assert.equal(editRes.ok, true, editRes.error);
    assert.match(editRes.commit, /^[0-9a-f]{40}$/);
    assert.equal(editRes.branch, "main");
    assert.equal(fx.revoked.length, 1);

    git(fx.bare, ["fsck", "--full"]);
    assert.equal(git(fx.bare, ["show", "main:content/posts/hello.md"]), "# Hello\n\nThis has a the typo.\n");
    assert.equal(git(fx.bare, ["show", "main:content/posts/keep.md"]), "# Keep\n\nUntouched.\n");
    assert.deepEqual(
      git(fx.bare, ["show", "main:static/images/pixel.bin"], { buffer: true }),
      Buffer.from([0, 1, 2, 255, 137, 80, 78, 71]),
    );

    // 2. Create nested files (including directory sorting edge case `a/` vs `a-file.md`)
    const createRes = await commitPrToArtifacts(
      fx.env,
      {
        id: 8,
        note: "Add new draft and nested data",
        changes_json: JSON.stringify([
          { path: "content/posts/new-draft.md", old: null, new: "---\ntitle: new\ndraft: true\n---\n\nHi.\n" },
          { path: "data/nested/item.json", old: null, new: '{"ok":true}\n' },
          { path: "content/a/second.md", old: null, new: "second\n" },
        ]),
      },
      null,
      { fetchImpl: fx.fetchImpl },
    );
    assert.equal(createRes.ok, true, createRes.error);
    git(fx.bare, ["fsck", "--full"]);
    assert.equal(git(fx.bare, ["show", "main:data/nested/item.json"]), '{"ok":true}\n');
    assert.equal(git(fx.bare, ["show", "main:content/a-file.md"]), "dash comes before slash in git trees\n");
    assert.equal(git(fx.bare, ["show", "main:content/a/second.md"]), "second\n");

    // 3. Delete all files inside `data/nested/` and verify empty ancestor dirs are pruned
    const delRes = await commitPrToArtifacts(
      fx.env,
      {
        id: 9,
        note: "Remove nested item",
        changes_json: JSON.stringify([
          { path: "data/nested/item.json", old: null, new: null },
        ]),
      },
      null,
      { commitMessage: "chore: prune nested item (#9)", fetchImpl: fx.fetchImpl },
    );
    assert.equal(delRes.ok, true, delRes.error);
    git(fx.bare, ["fsck", "--full"]);
    assert.equal(git(fx.bare, ["log", "-1", "--format=%s", "main"]).trim(), "chore: prune nested item (#9)");
    assert.doesNotMatch(git(fx.bare, ["ls-tree", "-r", "main"]), /data\/nested/);

    // gh#189: every commitPrToArtifacts call disposes the Artifacts RPC stub,
    // including successful merges.
    assert.equal(fx.repo.disposed, 3);
  } finally {
    fx.cleanup();
  }
});

test("commitPrToArtifacts enforces conflict detection, path allowlist, and token revocation on failure", async () => {
  const fx = makeBareFixture();
  try {
    // Disallowed paths rejected before touching Artifacts
    for (const badPath of [
      "src/worker.js",
      "wrangler.toml",
      "functions/api/editor.js",
      ".github/workflows/sync.yml",
    ]) {
      const res = await commitPrToArtifacts(
        fx.env,
        {
          id: 10,
          note: "Blocked path",
          changes_json: JSON.stringify([{ path: badPath, old: null, new: "x" }]),
        },
        null,
        { fetchImpl: fx.fetchImpl },
      );
      assert.equal(res.ok, false);
      assert.equal(res.status, 403, `expected 403 for ${badPath}`);
    }

    // Conflict against live main returns 422 without minting a token
    const conflict = await commitPrToArtifacts(
      fx.env,
      {
        id: 11,
        note: "Stale edit",
        changes_json: JSON.stringify([
          { path: "content/posts/hello.md", old: "does not exist on main", new: "new" },
        ]),
      },
      null,
      { fetchImpl: fx.fetchImpl },
    );
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, 422);
    assert.equal(fx.revoked.length, 0);

    // Non-fast-forward / failed push still revokes the write token
    const failPush = await commitPrToArtifacts(
      fx.env,
      {
        id: 12,
        note: "Push rejected",
        changes_json: JSON.stringify([
          { path: "content/posts/hello.md", old: "teh typo", new: "the typo" },
        ]),
      },
      null,
      {
        fetchImpl: async () =>
          new Response("0030unpack ok\n002eng refs/heads/main non-fast-forward\n0000", { status: 200 }),
      },
    );
    assert.equal(failPush.ok, false);
    assert.equal(failPush.status, 409);
    assert.equal(fx.revoked.length, 1);

    const errPush = await commitPrToArtifacts(
      fx.env,
      {
        id: 13,
        note: "Push 500",
        changes_json: JSON.stringify([
          { path: "content/posts/hello.md", old: "teh typo", new: "the typo" },
        ]),
      },
      null,
      { fetchImpl: async () => new Response("boom", { status: 500 }) },
    );
    assert.equal(errPush.ok, false);
    assert.equal(errPush.status, 502);
    assert.equal(fx.revoked.length, 2);

    // gh#189: the 403 checks return before any stub is minted; the conflict,
    // failed-push, and errored-push runs each mint one stub and dispose it.
    assert.equal(fx.repo.disposed, 3);
  } finally {
    fx.cleanup();
  }
});

test("commitPrToArtifacts disposes the Artifacts stub when HEAD cannot be resolved (gh#189)", async () => {
  const fx = makeEmptyLogFixture();
  try {
    const res = await commitPrToArtifacts(
      fx.env,
      {
        id: 14,
        note: "Unresolvable HEAD",
        changes_json: JSON.stringify([
          { path: "content/posts/hello.md", old: "teh typo", new: "the typo" },
        ]),
      },
      null,
      { fetchImpl: fx.fetchImpl },
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 503);
    assert.match(res.error, /Could not resolve HEAD commit/);
    assert.equal(fx.repo.disposed, 1);
  } finally {
    fx.cleanup();
  }
});

test("commitPrToArtifacts disposes the Artifacts stub when repo.log() throws (gh#189)", async () => {
  const fx = makeBareFixture();
  try {
    fx.repo.log = async () => {
      throw new Error("log backend unavailable");
    };
    await assert.rejects(
      commitPrToArtifacts(
        fx.env,
        {
          id: 15,
          note: "Log failure",
          changes_json: JSON.stringify([
            { path: "content/posts/hello.md", old: "teh typo", new: "the typo" },
          ]),
        },
        null,
        { fetchImpl: fx.fetchImpl },
      ),
      /log backend unavailable/,
    );
    assert.equal(fx.repo.disposed, 1);
  } finally {
    fx.cleanup();
  }
});

test("mutateFabricPr merge_git passes custom commitMessage, appends answer, and notifies Reply-To webhook", async () => {
  const fx = makeBareFixture();
  try {
    const pr = {
      id: 42,
      code: "code-42",
      scope: "/",
      status: "open",
      github_branch: null,
      note: "Fix typo in hello.md",
      answer: "Thanks, reviewing shortly.",
      changes_json: JSON.stringify([
        { path: "content/posts/hello.md", old: "teh typo", new: "the typo" },
      ]),
      reply_to_webhook: "https://chaos-relay.com/hook-42",
      reply_to_secret: "secret-42",
    };
    const db = {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              sql,
              params,
              async first() {
                if (sql.includes("SELECT * FROM fabric_pull_requests WHERE id = ?")) return pr;
                return null;
              },
              async run() {
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      },
      async batch(stmts) {
        for (const stmt of stmts) {
          if (stmt.sql.includes("UPDATE fabric_pull_requests")) {
            const [branch, answer] = stmt.params;
            pr.status = "merged";
            pr.github_branch = branch;
            pr.answer = answer;
          }
        }
        return stmts.map(() => ({ meta: { changes: 1 } }));
      },
    };

    const delivered = [];
    const res = await mutateFabricPr({
      db,
      env: fx.env,
      origin: "https://aifoc.us",
      actor: "paul@aifoc.us",
      id: 42,
      action: "merge_git",
      answer: "Merged with thanks!",
      commitMessage: "content: fix typo in hello post (#42)",
      fetchImpl: async (url, opts) => {
        if (String(url).startsWith("https://chaos-relay.com/")) {
          delivered.push({ url, sig: opts.headers["fabric-signature"], body: JSON.parse(opts.body) });
          return new Response('{"ok":true}', { status: 200 });
        }
        return fx.fetchImpl(url, opts);
      },
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.status, "merged");
    assert.equal(res.answer, "Thanks, reviewing shortly.\n\n---\n\nMerged with thanks!");
    assert.equal(res.webhookDelivered, true);
    assert.equal(git(fx.bare, ["log", "-1", "--format=%s", "main"]).trim(), "content: fix typo in hello post (#42)");
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].url, "https://chaos-relay.com/hook-42");
    assert.match(delivered[0].sig, /^sha256=[0-9a-f]{64}$/);
    assert.match(delivered[0].body.text, /Pull request #42 was merged\./);
    assert.match(delivered[0].body.text, /Merged with thanks!/);
    assert.equal(fx.repo.disposed, 1);
  } finally {
    fx.cleanup();
  }
});
