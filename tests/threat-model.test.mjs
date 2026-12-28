// THREAT_MODEL.md is read as an inventory of what the site can reach, so the
// parts that can be listed mechanically are checked against their source.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerTools } from "../assets/js/webmcp.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const model = read("THREAT_MODEL.md");
const section = (n) => model.slice(model.indexOf(`\n## ${n}. `), model.indexOf(`\n## ${n + 1}. `));

test("section 1 names every binding and variable in wrangler.toml", () => {
  const config = read("wrangler.toml").replace(/^\s*#.*$/gm, "");
  const bindings = [...config.matchAll(/^(?:binding|name)\s*=\s*"([A-Z][A-Z0-9_]*)"/gm)].map((m) => m[1]);
  const vars = [...config.slice(config.indexOf("[vars]")).matchAll(/^([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
  assert.ok(bindings.length >= 7 && vars.length >= 10, `${bindings} / ${vars}`);
  const missing = [...bindings, ...vars].filter((name) => !section(1).includes(`\`${name}\``));
  assert.deepEqual(missing, [], "add these to THREAT_MODEL.md section 1");
});

test("sections 3 and 4 name every WebMCP tool", () => {
  const names = [];
  registerTools({ registerTool: (tool) => names.push(tool.name) });
  assert.equal(names.length, 7, `the count in section 3 says seven: ${names}`);
  for (const n of [3, 4]) {
    assert.deepEqual(names.filter((name) => !section(n).includes(`\`${name}\``)), [], `add these to THREAT_MODEL.md section ${n}`);
  }
});
