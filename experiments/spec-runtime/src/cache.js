import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_ARTIFACTS_DIR = path.join(ROOT, ".cache", "artifacts");

export function artifactPath(key, cacheDir = DEFAULT_ARTIFACTS_DIR) {
  const safe = String(key || "");
  if (!/^[a-f0-9_-]+$/i.test(safe)) {
    throw new Error("Invalid cache key");
  }
  return path.join(cacheDir, `${safe}.json`);
}

export function getCachedArtifact(key, cacheDir = DEFAULT_ARTIFACTS_DIR) {
  const p = artifactPath(key, cacheDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function putCachedArtifact(key, artifact, cacheDir = DEFAULT_ARTIFACTS_DIR) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const p = artifactPath(key, cacheDir);
  fs.writeFileSync(p, JSON.stringify(artifact, null, 2), "utf8");
  return p;
}

export function listCachedArtifacts(cacheDir = DEFAULT_ARTIFACTS_DIR) {
  if (!fs.existsSync(cacheDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(cacheDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(cacheDir, name), "utf8")));
    } catch {}
  }
  return out.sort((a, b) => Number(b.generatedAt || 0) - Number(a.generatedAt || 0));
}

export function clearCachedArtifacts(cacheDir = DEFAULT_ARTIFACTS_DIR) {
  if (!fs.existsSync(cacheDir)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(cacheDir)) {
    if (!name.endsWith(".json")) continue;
    fs.unlinkSync(path.join(cacheDir, name));
    removed += 1;
  }
  return removed;
}
