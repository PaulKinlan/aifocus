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

function textContent(node) {
  if (!node) return "";
  if (typeof node.value === "string") return node.value;
  let out = "";
  for (const child of node.childNodes || []) {
    const tag = String(child.tagName || "").toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript") continue;
    out += textContent(child);
  }
  return out;
}

function hasClass(node, className) {
  const cls = (node.attrs || []).find((a) => String(a.name || "").toLowerCase() === "class")?.value || "";
  return cls.split(/\s+/).includes(className);
}

export function extractSpecDigestFromHtml(rawText, { maxChars = 24000 } = {}) {
  const raw = String(rawText || "");
  if (!/<!doctype\s+html|<html[\s>]/i.test(raw)) {
    return raw.trim().slice(0, maxChars);
  }

  const doc = parse(raw);
  const elements = walkElements(doc);
  const titleParts = [];
  const idlBlocks = [];
  const headingParts = [];
  const proseParts = [];

  for (const el of elements) {
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "title") {
      const t = textContent(el).replace(/\s+/g, " ").trim();
      if (t) titleParts.push(`# ${t}`);
    } else if ((tag === "pre" || tag === "code") && (hasClass(el, "idl") || hasClass(el, "def"))) {
      const t = textContent(el).trim();
      if (t) idlBlocks.push(t);
    } else if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
      const t = textContent(el).replace(/\s+/g, " ").trim();
      if (t) headingParts.push(`## ${t}`);
    } else if (tag === "p" || tag === "li") {
      const t = textContent(el).replace(/\s+/g, " ").trim();
      if (t && t.length > 20) proseParts.push(t);
    }
  }

  const sections = [];
  if (titleParts.length) sections.push(titleParts[0]);
  if (idlBlocks.length) sections.push("## WebIDL Interfaces\n" + idlBlocks.join("\n\n"));
  if (headingParts.length) sections.push("## Outline\n" + headingParts.slice(0, 24).join("\n"));
  if (proseParts.length) sections.push("## Specification Notes\n" + proseParts.slice(0, 40).join("\n\n"));
  const combined = sections.join("\n\n").trim() || raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return combined.slice(0, maxChars);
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
        mode: "eager",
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
        mode: "eager",
        mount,
        transport,
        format,
        text,
        integrity,
        href: resolvedUrl,
        specHash,
        insertAt: typeof endOffset === "number" ? endOffset : null,
      });
    } else if (tag === "link" && attrs.rel?.toLowerCase().split(/\s+/).includes("spec")) {
      const href = (attrs.href || "").trim();
      const mount = (attrs["data-mount"] || "").trim();
      const transport = (attrs["data-transport"] || "").trim() || null;
      const format = (attrs["data-format"] || "spec-doc").trim().toLowerCase();
      const integrity = (attrs.integrity || "").trim() || null;
      const mode = (attrs["data-mode"] || "lazy-proxy").trim().toLowerCase();
      if (!href || !mount) continue;

      const resolvedUrl = new URL(href, baseUrl).toString();
      const endOffset = el.sourceCodeLocation?.endOffset;

      if (mode === "eager") {
        if (typeof fetchSpec !== "function") {
          throw new Error(`Eager <link rel="spec" href="${href}"> requires fetchSpec`);
        }
        const rawText = String(await fetchSpec(resolvedUrl));
        if (integrity) verifySriIntegrity(rawText, integrity);
        const text = extractSpecDigestFromHtml(rawText);
        const specHash = sha256Hex(JSON.stringify({ mount, transport, format, integrity, text }));
        specs.push({
          sourceKind: "external-spec",
          mode: "eager",
          mount,
          transport,
          format,
          text,
          integrity,
          href: resolvedUrl,
          specHash,
          insertAt: typeof endOffset === "number" ? endOffset : null,
        });
      } else {
        const specHash = sha256Hex(JSON.stringify({ mount, transport, format, integrity, href: resolvedUrl, mode: "lazy-proxy" }));
        specs.push({
          sourceKind: "external-spec-proxy",
          mode: "lazy-proxy",
          mount,
          transport,
          format,
          text: null,
          integrity,
          href: resolvedUrl,
          specHash,
          insertAt: typeof endOffset === "number" ? endOffset : null,
        });
      }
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
