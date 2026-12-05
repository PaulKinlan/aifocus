import crypto from "node:crypto";
import { parse } from "parse5";

function attrMap(node) {
  const out = {};
  for (const a of node.attrs || []) {
    out[String(a.name || "").toLowerCase()] = String(a.value ?? "");
  }
  return out;
}

function walkElements(node, out = []) {
  for (const child of node.childNodes || []) {
    if (child.tagName) {
      out.push(child);
      walkElements(child, out);
    }
  }
  return out;
}

export function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

export function verifySriIntegrity(text, integrityAttr) {
  const raw = String(integrityAttr || "").trim();
  if (!raw) return { ok: true, algorithm: null };
  const tokens = raw.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const m = /^(sha256|sha384|sha512)-([A-Za-z0-9+/=]+)$/.exec(tok);
    if (!m) continue;
    const actual = crypto.createHash(m[1]).update(String(text ?? ""), "utf8").digest("base64");
    if (actual === m[2]) {
      return { ok: true, algorithm: m[1], expected: tok };
    }
    throw new Error(`Subresource Integrity check failed for capability spec (${m[1]}): expected ${m[2]}, got ${actual}`);
  }
  throw new Error(`Unsupported or malformed integrity attribute: ${raw}`);
}

export async function extractCapabilitySpecs(html, { baseUrl = "http://127.0.0.1/", fetchSpec } = {}) {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const elements = walkElements(doc);
  const specs = [];

  for (const el of elements) {
    const tag = String(el.tagName || "").toLowerCase();
    const attrs = attrMap(el);

    if (tag === "script" && attrs.type?.trim().toLowerCase() === "text/spec") {
      const text = (el.childNodes || []).map((n) => n.value || "").join("").trim();
      const mount = (attrs["data-mount"] || "").trim();
      const transport = (attrs["data-transport"] || "").trim();
      const format = (attrs["data-format"] || "webidl").trim().toLowerCase();
      if (!text || !mount || !transport) continue;

      const endOffset = el.sourceCodeLocation?.endOffset;
      const specHash = sha256Hex(JSON.stringify({ mount, transport, format, text }));
      specs.push({
        sourceKind: "inline-script",
        mount,
        transport,
        format,
        text,
        integrity: null,
        href: null,
        specHash,
        insertAt: typeof endOffset === "number" ? endOffset : null,
      });
    } else if (tag === "link" && attrs.rel?.toLowerCase().split(/\s+/).includes("capability-spec")) {
      const href = (attrs.href || "").trim();
      const mount = (attrs["data-mount"] || "").trim();
      const transport = (attrs["data-transport"] || "").trim();
      const format = (attrs["data-format"] || "webidl").trim().toLowerCase();
      const integrity = (attrs.integrity || "").trim() || null;
      if (!href || !mount || !transport) continue;
      if (typeof fetchSpec !== "function") {
        throw new Error(`External capability-spec <link href="${href}"> requires fetchSpec`);
      }

      const resolvedUrl = new URL(href, baseUrl).toString();
      const text = String(await fetchSpec(resolvedUrl)).trim();
      if (integrity) verifySriIntegrity(text, integrity);

      const endOffset = el.sourceCodeLocation?.endOffset;
      const specHash = sha256Hex(JSON.stringify({ mount, transport, format, integrity, text }));
      specs.push({
        sourceKind: "external-link",
        mount,
        transport,
        format,
        text,
        integrity,
        href: resolvedUrl,
        specHash,
        insertAt: typeof endOffset === "number" ? endOffset : null,
      });
    }
  }

  return specs;
}

function escapeInlineScript(js) {
  return String(js || "").replace(/<\/script/gi, "<\\/script");
}

export function injectSynthesizedShims(html, injections) {
  if (!injections.length) return html;
  const patches = [];
  const fallbackBlocks = [];

  for (const item of injections) {
    const provenanceScript =
      `<script data-spec-provenance="${item.artifactKey}">` +
      `(() => { if (!Array.isArray(navigator.__specProvenance)) { Object.defineProperty(navigator, "__specProvenance", { value: [], configurable: true }); } ` +
      `navigator.__specProvenance.push(${escapeInlineScript(JSON.stringify(item.provenance))}); })();` +
      `</script>`;
    const shimScript = `<script data-spec-mount="${item.spec.mount}" data-spec-hash="${item.spec.specHash}">\n${escapeInlineScript(item.code)}\n</script>`;
    const combined = `\n${shimScript}\n${provenanceScript}\n`;

    if (typeof item.spec.insertAt === "number") {
      patches.push({ offset: item.spec.insertAt, content: combined });
    } else {
      fallbackBlocks.push(combined);
    }
  }

  let out = html;
  patches.sort((a, b) => b.offset - a.offset);
  for (const p of patches) {
    out = out.slice(0, p.offset) + p.content + out.slice(p.offset);
  }
  if (fallbackBlocks.length) {
    const headClose = out.search(/<\/head>/i);
    const block = fallbackBlocks.join("\n");
    out = headClose >= 0 ? out.slice(0, headClose) + block + out.slice(headClose) : block + out;
  }
  return out;
}
