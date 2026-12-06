import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HELPERS_DIR = path.join(ROOT, "helpers");
export const BIN_DIR = path.join(ROOT, ".cache", "bin");

const HELPERS = [
  { name: "thermal", source: "thermal.swift", frameworks: ["Foundation"] },
  { name: "haptics", source: "haptics.swift", frameworks: ["AppKit", "Foundation"] },
  { name: "ble-gatt", source: "ble-gatt.swift", frameworks: ["CoreBluetooth", "Foundation"] },
  { name: "macos-accelerator", source: "macos-accelerator.swift", frameworks: ["Metal", "Foundation"] },
  { name: "macos-display", source: "macos-display.swift", frameworks: ["AppKit", "CoreGraphics", "Foundation"] },
  { name: "macos-vision", source: "macos-vision.swift", frameworks: ["NaturalLanguage", "Foundation"] },
];

export function ensureHelperBinary(name) {
  const def = HELPERS.find((h) => h.name === name);
  if (!def) return { ok: false, reason: `Unknown helper: ${name}` };
  if (process.platform !== "darwin") {
    return { ok: false, reason: `Swift hardware helpers require macOS (running ${process.platform})` };
  }

  const srcPath = path.join(HELPERS_DIR, def.source);
  const outPath = path.join(BIN_DIR, def.name);
  if (!fs.existsSync(srcPath)) return { ok: false, reason: `Missing helper source: ${srcPath}` };

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const srcStat = fs.statSync(srcPath);
  const binStat = fs.existsSync(outPath) ? fs.statSync(outPath) : null;
  if (binStat && binStat.mtimeMs >= srcStat.mtimeMs) {
    return { ok: true, path: outPath, cached: true };
  }

  const args = [srcPath, "-o", outPath, ...def.frameworks.flatMap((fw) => ["-framework", fw])];
  try {
    execFileSync("swiftc", args, { stdio: "pipe" });
    return { ok: true, path: outPath, cached: false };
  } catch (err) {
    return { ok: false, reason: String(err?.stderr || err?.message || err).slice(0, 400) };
  }
}

export function buildAllHelpers() {
  return HELPERS.map((h) => ({ name: h.name, ...ensureHelperBinary(h.name) }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const results = buildAllHelpers();
  for (const r of results) {
    console.log(r.ok ? `[ok] ${r.name} -> ${r.path}${r.cached ? " (cached)" : ""}` : `[skip] ${r.name}: ${r.reason}`);
  }
  const failed = results.filter((r) => !r.ok && process.platform === "darwin");
  if (failed.length) process.exit(1);
}
