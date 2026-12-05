function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k === "className") node.className = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

export function mountProvenancePanel(containerSelector = "#provenance-panel") {
  const host = document.querySelector(containerSelector);
  if (!host) return;

  const entries = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
  if (!entries.length) {
    host.replaceChildren(
      el("div", { className: "card" },
        el("strong", {}, "Synthesized Runtime Inactive"),
        el("p", { className: "muted" }, "This page was opened without the Interceptium CDP proxy, so inert <script type='text/spec'> / <link rel='capability-spec'> blocks were left uncompiled."),
      ),
    );
    return;
  }

  const cards = entries.map((p) => {
    const assertionList = el("ul", {},
      ...(p.verification?.assertions || []).map((a) =>
        el("li", {}, `${a.ok ? "[PASS]" : "[FAIL]"} ${a.name}`),
      ),
    );
    return el("div", { className: "card" },
      el("div", { className: "row" },
        el("span", { className: p.verification?.ok ? "badge ok" : "badge warn" }, p.verification?.ok ? "Verified in node:vm" : "Verification Failed"),
        el("span", { className: "badge" }, p.cached ? "Cache Hit" : "Fresh Synthesis"),
        el("span", { className: "badge" }, `${p.provider} / ${p.model}`),
      ),
      el("p", {}, el("strong", {}, "Mount: "), el("code", {}, p.mount), " via ", el("code", {}, p.transport)),
      el("p", { className: "muted" },
        `Format: ${p.format} | Source: ${p.sourceKind} | Synthesis: ${p.synthesisMs}ms | Total resolve: ${p.resolveMs}ms`,
      ),
      el("p", { className: "muted" }, `Spec hash: ${p.specHash?.slice(0, 16)}... | Artifact key: ${p.artifactKey?.slice(0, 16)}...`),
      p.integrity ? el("p", { className: "muted" }, `SRI: ${p.integrity}`) : null,
      assertionList,
    );
  });

  host.replaceChildren(el("h2", {}, "Runtime Synthesis Provenance"), ...cards);
}
