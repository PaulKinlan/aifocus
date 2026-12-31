// Compiled patterns for stored quotes. findRange() runs once per stored note
// on every render, and the same note text is rebuilt each time, so the RegExp
// for a quote is compiled once and reused. The cache is bounded: a page shows
// at most LIMIT notes, and a longer list must not grow the map without end.

export const QUOTE_PATTERN_LIMIT = 200;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const patterns = new Map();

// Whitespace is matched loosely, so the pattern is the escaped words joined by
// \s+. Returns null for a quote with no words in it.
export const quotePatternFor = (exact) => {
  const key = (exact ?? "").trim();
  const cached = patterns.get(key);
  if (cached) return cached;
  const words = key.split(/\s+/).map(escapeRegExp);
  if (words.length === 0 || !words[0]) return null;
  // Keep the most recently used pattern at the back of the map and drop the
  // oldest entry when it is full.
  if (patterns.size >= QUOTE_PATTERN_LIMIT) patterns.delete(patterns.keys().next().value);
  const pattern = new RegExp(words.join("\\s+"), "g");
  patterns.set(key, pattern);
  return pattern;
};

const candidatesFrom = (str, minWords, minChars, maxCandidates = 40) => {
  const tokens = String(str ?? "").trim().split(/\s+/).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (let len = tokens.length; len >= minWords; len -= 1) {
    for (let i = 0; i + len <= tokens.length; i += 1) {
      const phrase = tokens.slice(i, i + len).join(" ");
      if (phrase.length < minChars || seen.has(phrase)) continue;
      seen.add(phrase);
      out.push(phrase);
    }
  }
  out.sort((a, b) => b.length - a.length);
  return out.slice(0, maxCandidates);
};

const matchesFor = (text, candidates) => {
  const hits = [];
  for (const cand of candidates) {
    const pattern = quotePatternFor(cand);
    if (!pattern) continue;
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      hits.push({ start: match.index, end: match.index + match[0].length, length: cand.length });
    }
  }
  return hits;
};

// Re-anchor a note whose exact quote was edited, using longest contiguous
// spans from prefix/suffix first (preferring a prefix+suffix pair within
// 400 chars), then a >=3-word chunk of quote.exact.
export const findFallbackSpan = (text, quote) => {
  if (!text || !quote) return null;
  const prefixHits = matchesFor(text, candidatesFrom(quote.prefix, 2, 10));
  const suffixHits = matchesFor(text, candidatesFrom(quote.suffix, 2, 10));

  let bestPair = null;
  for (const p of prefixHits) {
    for (const s of suffixHits) {
      const dist = s.start - p.end;
      if (dist < 0 || dist > 400) continue;
      const score = p.length + s.length;
      if (!bestPair || score > bestPair.score || (score === bestPair.score && dist < bestPair.dist)) {
        bestPair = { start: p.start, end: p.end, score, dist };
      }
    }
  }
  if (bestPair) return { start: bestPair.start, end: bestPair.end };

  let bestSingle = null;
  for (const h of prefixHits) {
    if (!bestSingle || h.length > bestSingle.length) bestSingle = h;
  }
  for (const h of suffixHits) {
    if (!bestSingle || h.length > bestSingle.length) bestSingle = h;
  }
  if (bestSingle) return { start: bestSingle.start, end: bestSingle.end };

  const exactHits = matchesFor(text, candidatesFrom(quote.exact, 3, 12));
  let bestExact = null;
  for (const h of exactHits) {
    if (!bestExact || h.length > bestExact.length) bestExact = h;
  }
  return bestExact ? { start: bestExact.start, end: bestExact.end } : null;
};
