#!/usr/bin/env node
// tools/youtube-meta.mjs - record a video's size and title in data/youtube.json,
// where layouts/shortcodes/youtube.html reads them.
//
//   node tools/youtube-meta.mjs <video id> [<video id> ...]
//
// The lookup runs here and not in the Hugo build, so a build gives the same
// output whether or not YouTube can be reached.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DATA = fileURLToPath(new URL("../data/youtube.json", import.meta.url));
const TIMEOUT_MS = 15_000;

const usable = (meta) => meta.width > 0 && meta.height > 0;

// The player response has the video's own dimensions; oEmbed only has those of
// a suggested embed, so it is the fallback.
export async function lookup(id, fetchFn = fetch) {
  const meta = { width: 0, height: 0, title: "" };
  const getJson = async (url, init) => {
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const player = await getJson("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "com.google.android.youtube/20.10.38" },
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38" } }, videoId: id }),
  });
  meta.title = player?.videoDetails?.title ?? "";
  const format = player?.streamingData?.adaptiveFormats?.find((f) => f.width && f.height);
  if (format) Object.assign(meta, { width: format.width, height: format.height });
  if (!usable(meta) || !meta.title) {
    const watch = encodeURIComponent(`https://www.youtube.com/watch?v=${id}`);
    const oembed = await getJson(`https://www.youtube.com/oembed?url=${watch}&maxwidth=1280&maxheight=1280&format=json`);
    if (!usable(meta) && oembed) Object.assign(meta, { width: Number(oembed.width) || 0, height: Number(oembed.height) || 0 });
    meta.title ||= oembed?.title ?? "";
  }
  return usable(meta) ? meta : null;
}

async function main(ids) {
  if (!ids.length || ids.some((id) => !/^[\w-]{11}$/.test(id))) {
    console.error("usage: node tools/youtube-meta.mjs <11-character video id> [...]");
    process.exit(2);
  }
  const data = JSON.parse(readFileSync(DATA, "utf8"));
  for (const id of ids) {
    const meta = await lookup(id);
    if (!meta) {
      console.error(`youtube-meta: no size found for ${id}; nothing written for it`);
      process.exitCode = 1;
      continue;
    }
    data[id] = meta;
    console.log(`youtube-meta: ${id} ${meta.width}x${meta.height} ${JSON.stringify(meta.title)}`);
  }
  const sorted = Object.fromEntries(Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(DATA, `${JSON.stringify(sorted, null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
