// HTML text helpers shared by every module under functions/ and by the Node
// tools that parse remote pages. Keep one copy: three versions of escapeHtml
// had drifted apart before this file existed.

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

// Safe in element text and in single- or double-quoted attribute values.
export function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

// The character for a numeric reference. Values that are not a Unicode scalar
// value (zero, surrogates, above U+10FFFF) become U+FFFD, as in the HTML
// parser; String.fromCodePoint would throw a RangeError for some of them.
export function codePointToText(cp) {
  const valid = Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
  return valid ? String.fromCodePoint(cp) : "\ufffd";
}

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", times: "×",
};

// Decode one level of character references in a single pass, so "&amp;lt;"
// becomes "&lt;" and not "<". `unknown` gives the text for a name that is not
// in the table; by default the reference is left as written.
export function decodeEntities(text, unknown = (reference) => reference) {
  return String(text ?? "").replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi, (reference, hex, dec, name) => {
    if (hex) return codePointToText(parseInt(hex, 16));
    if (dec) return codePointToText(parseInt(dec, 10));
    return NAMED_ENTITIES[name.toLowerCase()] ?? unknown(reference);
  });
}
