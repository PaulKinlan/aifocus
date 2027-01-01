// HTML and plain-text renderers for Fabric pages on aifoc.us.
// - renderPullStatusHtml: scriptless, strict CSP, no referrer, no CORS.
// - renderCodeBrowserHtml: loads external /js/fabric-code.js (zero inline scripts).
// - renderForkHtml: scriptless HTML or plain text guide.

import { applySecurityHeaders } from "../headers.js";
import { escapeHtml } from "../html.js";
import { estimateTokens, firstLineTitle, plain } from "./security.js";
import { scopeDatasets, scopePrefix } from "./source.js";

const BASE_CSS = `
:root { color-scheme: light dark; --bg: light-dark(#fdfcf8, #1c1a17); --surface: light-dark(#f4f1ea, #26231f); --text: light-dark(#22201d, #ece8e0); --muted: light-dark(#666057, #a8a095); --line: light-dark(#d8d2c7, #3d3831); --link: light-dark(#1d57b2, #8ab4f8); --add: light-dark(#e6f6e8, #173d20); --del: light-dark(#fbe9e7, #4a1f1b); --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
* { box-sizing: border-box; }
body { margin: 0; padding: 2rem clamp(1rem, 4vw, 3rem) 4rem; background: var(--bg); color: var(--text); font: 16px/1.55 var(--sans); }
header, main { max-width: 1120px; margin: 0 auto; }
header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .75rem 1.5rem; padding-bottom: 1rem; border-bottom: 1px solid var(--line); margin-bottom: 1.5rem; }
.brand { font-size: 1.25rem; font-weight: 600; color: var(--text); text-decoration: none; }
nav { display: flex; flex-wrap: wrap; gap: .5rem 1rem; font-size: .95rem; }
a { color: var(--link); text-decoration: none; }
a:hover { text-decoration: underline; }
h1 { margin: 0 0 .5rem; font-size: 1.55rem; line-height: 1.25; }
h2 { margin: 1.75rem 0 .5rem; font-size: 1.15rem; }
.meta { display: flex; flex-wrap: wrap; gap: .5rem 1rem; color: var(--muted); font-size: .9rem; margin: 0 0 1rem; }
.badge { display: inline-block; padding: .1rem .5rem; border: 1px solid var(--line); border-radius: 999px; font-size: .82rem; color: var(--text); background: var(--surface); }
.note { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: .85rem 1rem; margin: 1rem 0; }
details { margin: 1rem 0; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
summary { cursor: pointer; padding: .55rem .85rem; background: var(--surface); font: 14px/1.4 var(--mono); }
.diff { margin: 0; padding: .5rem 0; font: 13px/1.5 var(--mono); overflow-x: auto; background: var(--bg); }
.diff div { padding: 0 .85rem; white-space: pre; }
.diff .add { background: var(--add); }
.diff .del { background: var(--del); }
.diff .hunk { color: var(--muted); background: var(--surface); }
pre.codebox { background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: .85rem 1rem; overflow-x: auto; font: 13px/1.5 var(--mono); white-space: pre-wrap; }
.fabric-tabs { display: flex; flex-wrap: wrap; gap: .5rem; margin: 0 0 1rem; }
.fabric-tabs button, .fabric-btn { font: inherit; font-size: .92rem; color: var(--text); background: var(--surface); border: 1px solid var(--line); border-radius: 5px; padding: .4rem .8rem; cursor: pointer; }
.fabric-tabs button[aria-pressed="true"], .fabric-btn-primary { background: var(--link); color: #fff; border-color: var(--link); }
.fabric-grid { display: grid; grid-template-columns: minmax(220px, 280px) minmax(0, 1fr); gap: 1rem; align-items: start; }
.fabric-sidebar { border: 1px solid var(--line); border-radius: 6px; background: var(--surface); padding: .75rem; max-height: 75vh; overflow: auto; }
.fabric-filter { width: 100%; font: inherit; font-size: .9rem; padding: .4rem .55rem; border: 1px solid var(--line); border-radius: 4px; background: var(--bg); color: var(--text); margin-bottom: .5rem; }
.fabric-list { list-style: none; margin: 0; padding: 0; }
.fabric-list button { display: block; width: 100%; text-align: left; font: 13px/1.4 var(--mono); padding: .3rem .4rem; border: 0; background: transparent; color: var(--text); border-radius: 4px; cursor: pointer; overflow-wrap: anywhere; }
.fabric-list button:hover { background: var(--bg); color: var(--link); }
.fabric-list button[aria-current="true"] { background: var(--link); color: #fff; font-weight: 600; }
.fabric-banner { background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: .65rem .85rem; margin: 0 0 .85rem; font-size: .92rem; color: var(--muted); }
.fabric-banner strong { color: var(--text); }
.fabric-banner code { font: 12.5px/1.4 var(--mono); color: var(--text); }
.fabric-pane { border: 1px solid var(--line); border-radius: 6px; padding: .85rem; min-width: 0; }
.fabric-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-bottom: .75rem; }
.fabric-editor { width: 100%; min-height: 360px; font: 13px/1.5 var(--mono); padding: .75rem; border: 1px solid var(--line); border-radius: 5px; background: var(--bg); color: var(--text); resize: vertical; }
.fabric-split { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; }
.fabric-preview { width: 100%; min-height: 440px; border: 1px solid var(--line); border-radius: 5px; background: #fff; }
.fabric-note-input { width: 100%; font: inherit; font-size: .92rem; padding: .5rem .6rem; border: 1px solid var(--line); border-radius: 5px; background: var(--bg); color: var(--text); margin: .5rem 0; }
.fabric-status { font-size: .9rem; color: var(--muted); margin: .5rem 0; }
.fabric-lines { margin: 0; padding: .5rem 0; font: 12.5px/1.5 var(--mono); overflow-x: auto; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); max-height: 68vh; }
.fabric-line { display: flex; padding: 0 .65rem; white-space: pre; }
.fabric-ln { flex: none; width: 4.5ch; text-align: right; padding-right: 1ch; color: var(--muted); user-select: none; }
.fabric-msg { border: 1px solid var(--line); border-radius: 6px; padding: .65rem .85rem; margin: .5rem 0; background: var(--surface); white-space: pre-wrap; }
.fabric-agent-bar { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; margin: 0 0 .65rem; padding: .5rem .65rem; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; font-size: .88rem; }
.fabric-agent-bar-label { color: var(--muted); font-weight: 600; margin-right: .15rem; }
.fabric-agent-chip { font: inherit; font-size: .84rem; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: 5px; padding: .24rem .55rem; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
.fabric-agent-chip:hover { border-color: var(--link); color: var(--link); text-decoration: none; }
.fabric-agent-details { margin: 0 0 .75rem; }
.fabric-agent-body { padding: .75rem .85rem; display: grid; gap: .65rem; background: var(--bg); }
.fabric-agent-prompt { width: 100%; min-height: 92px; font: 12.5px/1.45 var(--mono); padding: .6rem .7rem; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--text); resize: vertical; }
.fabric-cmd-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .4rem; font-size: .85rem; color: var(--muted); margin-bottom: .25rem; }
.fabric-agent-body pre.codebox { margin: 0; font-size: 12.5px; }
@media (max-width: 820px) { .fabric-grid, .fabric-split { grid-template-columns: 1fr; } .fabric-sidebar { max-height: 40vh; } }
`;

function parsePatchFiles(patchText) {
  const files = [];
  if (!patchText || typeof patchText !== "string") return files;
  const lines = patchText.replace(/\r\n/g, "\n").split("\n");
  let current = null;
  for (const line of lines) {
    // Only empty files have this header, because they have no changed lines to show.
    const empty = /^diff --git (a\/\S+) (b\/\S+)$/.exec(line);
    if (empty) {
      if (current) files.push(current);
      current = { from: empty[1], to: empty[2], lines: [] };
      continue;
    }
    if (current && current.lines.length === 0 && /^(?:new|deleted) file mode /.test(line)) {
      current[line.startsWith("new") ? "from" : "to"] = "/dev/null";
      continue;
    }
    if (line.startsWith("--- ")) {
      if (current) files.push(current);
      current = { from: line.slice(4).trim(), to: "", lines: [] };
      continue;
    }
    if (current && line.startsWith("+++ ")) {
      current.to = line.slice(4).trim();
      continue;
    }
    if (current) {
      current.lines.push(line);
    }
  }
  if (current) files.push(current);
  return files;
}

function renderDiffBlocks(patchText) {
  const files = parsePatchFiles(patchText);
  if (files.length === 0) return "";
  const shown = files.slice(0, 100);
  const blocks = shown.map((file) => {
    const rawName =
      file.to && file.to !== "/dev/null"
        ? file.to.replace(/^b\//, "")
        : file.from.replace(/^a\//, "");
    const statusLabel =
      file.from === "/dev/null"
        ? " (added)"
        : file.to === "/dev/null"
          ? " (deleted)"
          : "";
    const truncated = file.lines.length > 400;
    const rows = file.lines.slice(0, 400).map((line) => {
      const cls = line.startsWith("+")
        ? "add"
        : line.startsWith("-")
          ? "del"
          : line.startsWith("@@")
            ? "hunk"
            : "";
      return `<div${cls ? ` class="${cls}"` : ""}>${escapeHtml(plain(line))}</div>`;
    });
    if (truncated) {
      rows.push(`<div class="hunk">... (${file.lines.length - 400} more lines truncated)</div>`);
    }
    return `<details${truncated ? "" : " open"}><summary>${escapeHtml(plain(rawName))}${escapeHtml(statusLabel)}</summary><div class="diff">${rows.join("")}</div></details>`;
  });
  if (files.length > 100) {
    blocks.push(`<p class="meta">And ${files.length - 100} more files.</p>`);
  }
  return blocks.join("\n");
}

function isSafeGithubUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com";
  } catch {
    return false;
  }
}

export function renderPullStatusHtml({ origin, scope, pr, isOwner = false }) {
  const title = firstLineTitle(plain(pr.note));
  const fullNote = plain(pr.note || "");
  const rest = fullNote.startsWith(plain(firstLineTitle(pr.note)))
    ? fullNote.slice(plain(firstLineTitle(pr.note)).length).trim()
    : fullNote;
  const when = new Date(pr.created_at).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const prefix = scopePrefix(scope);
  const githubLink = isSafeGithubUrl(pr.github_pr_url)
    ? `<a href="${escapeHtml(pr.github_pr_url)}" rel="noreferrer noopener">GitHub PR</a>`
    : "";
  const ownerLink = isOwner
    ? `<a href="/admin/fabric/?view=prs&amp;pr=${escapeHtml(pr.id)}" rel="noreferrer">Review in /admin/</a>`
    : "";
  const hasChanges = pr.changes_json && pr.changes_json !== "[]";
  const diffHtml = hasChanges
    ? renderDiffBlocks(pr.patch_text) || `<p class="meta">No file differences recorded.</p>`
    : `<p class="meta">Sent in words alone, with no file changes.</p>`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>Fabric PR #${escapeHtml(pr.id)} · aifoc.us</title>
<style>${BASE_CSS}</style>
</head>
<body>
<header>
  <a class="brand" href="${escapeHtml(prefix || "/")}" rel="noreferrer">aifoc.us${escapeHtml(prefix)}</a>
  <nav aria-label="Fabric"><a href="${escapeHtml(prefix)}/_fabric/code" rel="noreferrer">Code</a><a href="${escapeHtml(prefix)}/_fabric/fork" rel="noreferrer">Fork</a></nav>
</header>
<main>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">
    <span class="badge">#${escapeHtml(pr.id)} · ${escapeHtml(pr.status)}</span>
    <span>base ${escapeHtml(pr.base_version)}</span>
    <span>scope ${escapeHtml(pr.scope || scope)}</span>
    <span>${escapeHtml(when)}</span>
    ${pr.author_name ? `<span>from ${escapeHtml(plain(pr.author_name))} (unverified)</span>` : ""}
    ${githubLink}
    ${ownerLink}
  </div>
  ${rest ? `<p class="note">${escapeHtml(rest)}</p>` : ""}
  ${pr.answer ? `<h2>Answer from Paul</h2><p class="note">${escapeHtml(plain(pr.answer))}</p>` : ""}
  ${diffHtml}
</main>
</body>
</html>`;

  return applySecurityHeaders(
    new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "X-Content-Type-Options": "nosniff",
        Vary: "Accept",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    }),
  );
}

export function renderCodeBrowserHtml({ origin, scope, manifest }) {
  const prefix = scopePrefix(scope);
  const scopeInfo = manifest?.scopes?.[scope] || { label: `aifoc.us${prefix}` };
  const scriptVersion = manifest?.version ? `?v=${encodeURIComponent(manifest.version)}` : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Fabric Code · ${escapeHtml(scopeInfo.label)}</title>
<style>${BASE_CSS}</style>
</head>
<body>
<header>
  <a class="brand" href="${escapeHtml(prefix || "/")}">aifoc.us${escapeHtml(prefix)}</a>
  <nav aria-label="Scopes">
    <a href="/_fabric/code"${scope === "/" ? ' aria-current="page"' : ""}>Whole site</a>
    <a href="/stats/_fabric/code"${scope === "/stats" ? ' aria-current="page"' : ""}>/stats/</a>
    <a href="/browser-changes/_fabric/code"${scope === "/browser-changes" ? ' aria-current="page"' : ""}>/browser-changes/</a>
    <a href="${escapeHtml(prefix)}/_fabric/fork">Fork</a>
  </nav>
</header>
<main id="fabric-app" data-scope="${escapeHtml(scope)}" data-version="${escapeHtml(manifest?.version || "")}" data-origin="${escapeHtml(origin)}">
  <h1>${escapeHtml(scopeInfo.label)}</h1>
  <p class="fabric-banner"><strong>Human view of an agent interface.</strong> Fabric is built for coding agents and scripts to inspect this site and propose changes over HTTP; this page is a browser-friendly viewer over the same endpoints (<a href="${escapeHtml(prefix)}/_fabric"><code>${escapeHtml(prefix)}/_fabric</code></a>, <a href="${escapeHtml(prefix)}/_fabric/source/live"><code>source/live</code></a>, <a href="${escapeHtml(prefix)}/_fabric/data/live"><code>data/live</code></a>, <a href="https://fabric.stevekrouse.com/protocol" rel="noopener noreferrer">the Fabric protocol</a>).</p>
  <p class="fabric-status" id="fabric-status" role="status" aria-live="polite">Loading Fabric manifest...</p>
</main>
<script type="module" src="/js/fabric-code.js${escapeHtml(scriptVersion)}"></script>
</body>
</html>`;

  return applySecurityHeaders(
    new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        Vary: "Accept",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-src blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
      },
    }),
  );
}

export function renderForkHtml({
  origin,
  scope,
  manifest,
  hasGit = false,
  wantsText = false,
  wantsMarkdown = false,
  extraHeaders = {},
}) {
  const prefix = scopePrefix(scope);
  const scopeInfo = manifest?.scopes?.[scope] || {
    label: `aifoc.us${prefix}`,
    description: "Essays, tools, datasets, and source files.",
  };
  const toolCount = manifest?.tools?.length || 0;
  const datasets = scopeDatasets(manifest, scope);
  const datasetNames = Object.keys(datasets);
  const cloneCmd = hasGit
    ? `git clone ${origin}/_fabric/git aifocus`
    : "git clone https://github.com/PaulKinlan/aifocus.git";
  const mirrorNoteText = hasGit
    ? [
        "",
        `Self-hosted directly from ${origin}/_fabric/git (Cloudflare Artifacts), with a synced mirror at https://github.com/PaulKinlan/aifocus.git.`,
      ]
    : [];

  const plainText = [
    `# Forking ${scopeInfo.label}`,
    "",
    scopeInfo.description,
    "",
    "## Clone the full repository",
    cloneCmd,
    "cd aifocus",
    "npm install",
    "npm run dev",
    "npm test",
    ...mirrorNoteText,
    "",
    `## Read this scope via Fabric (${origin}${prefix}/_fabric)`,
    `- Manifest (JSON): curl -H "Accept: application/json" ${origin}${prefix}/_fabric`,
    `- File list: ${origin}${prefix}/_fabric/source/live`,
    `- Single file: ${origin}${prefix}/_fabric/source/live/<path>`,
    `- Datasets: ${origin}${prefix}/_fabric/data/live`,
    `- Code and tool browser: ${origin}${prefix}/_fabric/code`,
    `- Standalone HTML tools (${toolCount}): ${origin}/_fabric/code?tab=tools`,
    "",
    "## Available datasets",
    ...datasetNames.map((n) => `- ${n}: ${origin}${prefix}/_fabric/data/live/${n}`),
    "",
    "## Propose a change",
    `POST ${origin}${prefix}/_fabric/pull-requests with plain text or JSON { "note": "...", "base": "${manifest?.version || "live"}", "changes": [{ "path": "...", "old": "...", "new": "..." }] }.`,
    "",
    "License: ISC (Cloudflare Radar CSVs CC BY-NC 4.0; Arena CSVs CC BY 4.0).",
    "",
  ].join("\n");

  if (wantsMarkdown) {
    return applySecurityHeaders(
      new Response(plainText, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "x-markdown-tokens": String(estimateTokens(plainText)),
          Vary: "Accept",
          ...extraHeaders,
        },
      }),
    );
  }

  if (wantsText) {
    return applySecurityHeaders(
      new Response(plainText, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          Vary: "Accept",
          ...extraHeaders,
        },
      }),
    );
  }

  const datasetList = datasetNames
    .map(
      (n) =>
        `<li><a href="${escapeHtml(prefix)}/_fabric/data/live/${escapeHtml(n)}">${escapeHtml(n)}</a> — ${escapeHtml(datasets[n].description || "")}</li>`,
    )
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Fork · ${escapeHtml(scopeInfo.label)}</title>
<style>${BASE_CSS}</style>
</head>
<body>
<header>
  <a class="brand" href="${escapeHtml(prefix || "/")}">aifoc.us${escapeHtml(prefix)}</a>
  <nav aria-label="Fabric">
    <a href="${escapeHtml(prefix)}/_fabric/code">Code</a>
    <a href="${escapeHtml(prefix)}/_fabric/code?tab=tools">Tools (${toolCount})</a>
    <a href="${escapeHtml(prefix)}/_fabric/code?tab=data">Datasets</a>
  </nav>
</header>
<main>
  <h1>Fork ${escapeHtml(scopeInfo.label)}</h1>
  <p>${escapeHtml(scopeInfo.description)}</p>
  <h2>Run the full site locally</h2>
  <pre class="codebox">${escapeHtml(cloneCmd)}
cd aifocus
npm install
npm run dev
npm test</pre>
  ${
    hasGit
      ? `<p class="meta">Self-hosted directly from <code>${escapeHtml(origin)}/_fabric/git</code> (Cloudflare Artifacts), with a synced mirror on <a href="https://github.com/PaulKinlan/aifocus.git">GitHub</a>.</p>`
      : ""
  }
  <h2>Build on just /stats/, /browser-changes/, or a single tool</h2>
  <ul>
    <li>Manifest JSON: <a href="${escapeHtml(prefix)}/_fabric">${escapeHtml(prefix)}/_fabric</a></li>
    <li>Source listing: <a href="${escapeHtml(prefix)}/_fabric/source/live">${escapeHtml(prefix)}/_fabric/source/live</a></li>
    <li>Browser editor &amp; sandboxed HTML tool previews: <a href="/_fabric/code?tab=tools">/_fabric/code?tab=tools</a></li>
  </ul>
  <h2>Live datasets</h2>
  <ul>${datasetList}</ul>
  <h2>Propose a change back</h2>
  <p>Send plain text or structured JSON edits to <code>${escapeHtml(origin + prefix)}/_fabric/pull-requests</code>. Every submission returns a capability <code>statusUrl</code> where you can inspect the diff and status.</p>
  <p class="meta">License: ISC (except Cloudflare Radar data under CC BY-NC 4.0 and Arena data under CC BY 4.0).</p>
</main>
</body>
</html>`;

  return applySecurityHeaders(
    new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        Vary: "Accept",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'",
      },
    }),
  );
}
