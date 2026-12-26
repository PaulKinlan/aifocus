// Maps the blocks of a rendered essay to the Markdown they came from, so one
// paragraph can be edited in place. Hugo's output has no source positions, so
// blocks are matched on their letters and digits alone, in order. A block that
// doesn't match exactly gets no mapping, and is edited in the whole-essay view.

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const MAX_JOINED_BLOCKS = 60;

// Split Markdown at blank lines, outside code fences.
// Returns [{ start, end }] offsets, without the line break at the end.
export function splitBlocks(markdown) {
  const blocks = [];
  let start = -1;
  let end = 0;
  let fence = null;
  for (let at = 0; at < markdown.length; ) {
    const next = markdown.indexOf("\n", at);
    const lineEnd = next === -1 ? markdown.length : next;
    const line = markdown.slice(at, lineEnd).replace(/\r$/, "");
    if (!fence && !line.trim()) {
      if (start !== -1) blocks.push({ start, end });
      start = -1;
    } else {
      if (start === -1) start = at;
      end = at + line.length;
      const mark = FENCE_RE.exec(line)?.[1];
      if (mark && !fence) fence = mark;
      else if (fence && mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) {
        fence = null;
      }
    }
    at = lineEnd + 1;
  }
  if (start !== -1) blocks.push({ start, end });
  return blocks;
}

// Letters and digits only: punctuation, quotes and spacing differ after rendering.
export function lettersOf(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function plainOf(markdown) {
  return lettersOf(
    markdown
      // Tags and links inside code are text.
      .replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (_, ticks, code) => code.replace(/[<>[\](){}&]/g, " "))
      .replace(/\{\{[<%][\s\S]*?[%>]\}\}/g, "")
      .replace(/^ {0,3}\[[^\]]+\]:\s+\S+.*$/gm, "")
      .replace(/!\[[^\]]*\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "")
      .replace(/\]\((?:[^()\s]|\([^()]*\))*(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, "]")
      .replace(/\]\[[^\]]*\]/g, "]")
      .replace(/<(https?:[^>\s]+)>/g, "$1")
      .replace(/<\/?[a-zA-Z][^>]*>/g, "")
      .replace(/&(?:[a-z]+|#\d+|#x[\da-f]+);/gi, "")
      .replace(/^[ \t>]*(?:\d+[.)]|[-*+])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
      .replace(/^(#{1,6} .*?)[ \t]*\{#[^}]*\}[ \t]*$/gm, "$1"),
  );
}

// `texts` is the text of each rendered block, in order. Returns, for each, the
// { start, end } of its Markdown, or null.
export function matchBlocks(texts, markdown) {
  const blocks = splitBlocks(markdown);
  const plain = blocks.map(({ start, end }) => plainOf(markdown.slice(start, end)));
  let cursor = 0;
  return texts.map((text) => {
    const wanted = lettersOf(text);
    if (!wanted) return null;
    for (let first = cursor; first < blocks.length; first++) {
      if (!plain[first] || !wanted.startsWith(plain[first])) continue;
      let joined = "";
      // A list with blank lines between its items is several blocks.
      for (let last = first; last < Math.min(blocks.length, first + MAX_JOINED_BLOCKS); last++) {
        joined += plain[last];
        if (!wanted.startsWith(joined)) break;
        if (joined === wanted) {
          cursor = last + 1;
          return { start: blocks[first].start, end: blocks[last].end };
        }
      }
    }
    return null;
  });
}
