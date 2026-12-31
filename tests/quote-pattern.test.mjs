// The quote pattern cache behind findRange() in reader.js. A pattern is
// compiled once per distinct stored quote and reused on every later render.
import test from "node:test";
import assert from "node:assert/strict";

import { QUOTE_PATTERN_LIMIT, findFallbackSpan, quotePatternFor } from "../assets/js/quote-pattern.js";

const firstWord = (text) => [...text.matchAll(quotePatternFor("one two three"))][0]?.[0] ?? null;

test("the same quote returns the same compiled pattern", () => {
  const a = quotePatternFor("a quote worth caching");
  const b = quotePatternFor("a quote worth caching");
  assert.ok(a instanceof RegExp);
  assert.equal(a, b);
});

test("the cache key ignores leading and trailing whitespace", () => {
  assert.equal(quotePatternFor("  same words here  "), quotePatternFor("same words here"));
});

test("whitespace inside the quote matches any run of whitespace", () => {
  const pattern = quotePatternFor("loose   spacing");
  assert.equal(pattern.lastIndex, 0);
  assert.ok("before loose \n\t spacing after".match(pattern));
  assert.ok(!("before loose-spacing after".match(quotePatternFor("loose spacing"))));
});

test("regex metacharacters in a quote are matched literally", () => {
  const text = "costs 1+1 (really) $5 [sic] a.b*c";
  assert.ok(text.match(quotePatternFor("1+1 (really) $5 [sic] a.b*c")));
  assert.ok(!text.match(quotePatternFor("1+1 (really) $5 [sic] axbxc")));
});

test("a later match does not depend on the previous caller's position", () => {
  const pattern = quotePatternFor("repeated passage");
  const text = "repeated passage then repeated passage";
  assert.deepEqual([...text.matchAll(pattern)].length, 2);
  assert.deepEqual([...text.matchAll(pattern)].length, 2);
});

test("an empty or whitespace-only quote has no pattern", () => {
  assert.equal(quotePatternFor(""), null);
  assert.equal(quotePatternFor("   \n\t "), null);
  assert.equal(quotePatternFor(undefined), null);
});

test("the cache is bounded and evicts the oldest entry", () => {
  const quotes = Array.from({ length: QUOTE_PATTERN_LIMIT + 5 }, (_, i) => `quote number ${i}`);
  const patterns = quotes.map((q) => quotePatternFor(q));
  // A fresh call for an evicted quote compiles a new pattern rather than
  // returning the old one, and the map never holds more than the limit.
  assert.notEqual(quotePatternFor(quotes[0]), patterns[0]);
  assert.equal(quotePatternFor(quotes.at(-1)), patterns.at(-1));
  assert.equal(quotePatternFor(quotes[0]), quotePatternFor(quotes[0]));
  assert.ok(QUOTE_PATTERN_LIMIT > 0);
});

test("patterns match the quote they were built for", () => {
  assert.equal(firstWord("xx one two three yy"), "one two three");
});

test("findFallbackSpan re-anchors edited quotes via prefix/suffix or partial exact match", () => {
  const revised =
    "1. This blog supports Fabric - go to aifoc.us/_fabric and you can see how to pair your agent too. Malleability and authorization are orthogonal: on this site it's my voice so I retain control, while it has Git built directly into the site.";
  const span = findFallbackSpan(revised, {
    exact: "not completely malleable",
    prefix: "ur agent too. While the site is",
    suffix: "(I retain control after all), i",
  });
  assert.ok(span, "expected fallback anchor for edited quote");
  assert.match(revised.slice(span.start, span.end), /agent too/i);

  // Prefers a nearby prefix+suffix pair over an isolated earlier match.
  const multi =
    "intro alpha beta gamma filler far away ".repeat(15) +
    "real intro alpha beta gamma EDITED omega psi chi end";
  const pairSpan = findFallbackSpan(multi, {
    exact: "original phrase",
    prefix: "alpha beta gamma",
    suffix: "omega psi chi",
  });
  assert.ok(pairSpan);
  assert.ok(pairSpan.start > 400, "expected anchor near matching suffix, not isolated first match");

  // Falls back to a >=3-word chunk of quote.exact when prefix & suffix are gone.
  const exactOnly = findFallbackSpan("completely rewritten text with shared long middle words here now", {
    exact: "changed start shared long middle words changed end",
    prefix: "nothing matches here",
    suffix: "nor anything here",
  });
  assert.ok(exactOnly);
  assert.equal(exactOnly && "completely rewritten text with shared long middle words here now".slice(exactOnly.start, exactOnly.end), "shared long middle words");

  // Short words alone do not produce false anchors.
  assert.equal(findFallbackSpan("some completely unrelated paragraph text", {
    exact: "no",
    prefix: "a b c",
    suffix: "d e",
  }), null);
});
