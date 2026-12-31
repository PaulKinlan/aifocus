// Keeps the current branch (`main`) and the Cloudflare Artifacts repository
// behind aifoc.us/_fabric/git in sync, both ways:
//   node scripts/sync.mjs [https://aifoc.us/_fabric/git]
//
// Modeled on PaulKinlan/fabric-harness scripts/sync.mjs. A GitHub Action
// (.github/workflows/sync.yml) runs it on push to main and every 15 minutes.
// Without AIFOCUS_GIT_PASSWORD it only pulls in commits already on the site.
import { execFileSync, spawnSync } from "node:child_process";

const site = process.argv[2] ?? "https://aifoc.us/_fabric/git";
const password = process.env.AIFOCUS_GIT_PASSWORD || "";

const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

const isAncestor = (one, other) =>
  spawnSync("git", ["merge-base", "--is-ancestor", one, other]).status === 0;

// Pass the push password through a transient credential helper env var so it
// never appears in a URL, file, argv, or log.
const pushToSite = (commit) =>
  execFileSync(
    "git",
    [
      "-c",
      "credential.helper=",
      "-c",
      'credential.helper=!f() { echo username=admin; echo "password=$AIFOCUS_GIT_PASSWORD"; }; f',
      "push",
      "-q",
      site,
      `${commit}:refs/heads/main`,
    ],
    { stdio: "inherit" },
  );

// Push large catch-ups or initial bootstraps in small first-parent commit
// batches so individual HTTP packs stay well under edge request limits.
const pushInChunks = (fromCommit, toCommit, step = 50) => {
  const range = fromCommit ? `${fromCommit}..${toCommit}` : toCommit;
  const commits = git("rev-list", "--first-parent", "--reverse", range)
    .split("\n")
    .filter(Boolean);
  if (commits.length <= step) {
    pushToSite(toCommit);
    return;
  }
  const checkpoints = [];
  for (let i = step - 1; i < commits.length; i += step) {
    checkpoints.push(commits[i]);
  }
  if (checkpoints.at(-1) !== toCommit) checkpoints.push(toCommit);
  for (let i = 0; i < checkpoints.length; i++) {
    const target = checkpoints[i];
    console.log(`Pushing chunk ${i + 1}/${checkpoints.length} (${target.slice(0, 7)})`);
    pushToSite(target);
  }
};

const remoteRefs = git("ls-remote", "--heads", site, "main");
const ours = git("rev-parse", "HEAD");

if (!remoteRefs) {
  if (!password) {
    console.log("The Artifacts repository is empty. Set AIFOCUS_GIT_PASSWORD to bootstrap main.");
  } else {
    pushInChunks(null, ours);
    console.log(`Bootstrapped empty Artifacts repo with ${ours}`);
  }
  process.exit(0);
}

git("fetch", "-q", site, "main");
const theirs = git("rev-parse", "FETCH_HEAD");

if (ours === theirs) {
  console.log("Both are the same");
} else if (isAncestor(ours, theirs)) {
  git("push", "-q", "origin", `${theirs}:refs/heads/main`);
  console.log(`Took in ${theirs} from the site`);
} else if (!password) {
  console.log(
    "This has commits that the site doesn't have. Set AIFOCUS_GIT_PASSWORD to push them.",
  );
} else if (isAncestor(theirs, ours)) {
  pushInChunks(theirs, ours);
  console.log(`Sent ${ours} to the site`);
} else {
  const { status } = spawnSync(
    "git",
    [
      "-c",
      "user.name=aifocus-sync",
      "-c",
      "user.email=sync@aifoc.us",
      "merge",
      "-q",
      "--no-edit",
      "-m",
      "Merge changes from aifoc.us Artifacts",
      theirs,
    ],
    { stdio: "inherit" },
  );
  if (status !== 0) {
    console.error("Both branches changed the same lines. Merge by hand and push.");
    process.exit(1);
  }
  const merged = git("rev-parse", "HEAD");
  pushToSite(merged); // Push to Artifacts first, then mirror back to GitHub.
  git("push", "-q", "origin", `${merged}:refs/heads/main`);
  console.log(`Merged both into ${merged}`);
}
