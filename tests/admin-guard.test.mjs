// Every handler under functions/api/admin/ must refuse a request that has no
// Cloudflare Access credential. There is no prefix-level guard, so a new module
// that forgets verifyAccess()/requireAdmin() would be public.
import test from "node:test";
import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { AUD, ORIGIN, TEAM } from "./helpers/reader-fixtures.mjs";

const ROOT = new URL("..", import.meta.url);
const MODULES = globSync("functions/api/admin/**/*.js", { cwd: ROOT }).sort();
const METHODS = { onRequestGet: "GET", onRequestPost: "POST", onRequestPut: "PUT", onRequestPatch: "PATCH", onRequestDelete: "DELETE" };

// Touching a binding before the guard has answered is a failure too.
const untouchable = (name) => new Proxy({}, {
  get(_, key) {
    throw new Error(`${name}.${String(key)} was used before the Access check`);
  },
});

test("every admin handler refuses a request without an Access credential", async () => {
  assert.ok(MODULES.length >= 30, `found only ${MODULES.length} admin modules`);
  let handlers = 0;
  for (const file of MODULES) {
    const exported = Object.entries(await import(new URL(file, ROOT))).filter(([name]) => name.startsWith("onRequest"));
    assert.ok(exported.length > 0, `${file} exports no handler`);
    for (const [name, handler] of exported) {
      // A catch-all onRequest has to refuse both a read and a write.
      for (const method of METHODS[name] ? [METHODS[name]] : ["GET", "POST"]) {
        const env = {
          ACCESS_TEAM_DOMAIN: TEAM,
          ACCESS_AUD: AUD,
          READER_DB: untouchable("READER_DB"),
          CORPUS_BUCKET: untouchable("CORPUS_BUCKET"),
          ATPROTO_PDS: untouchable("ATPROTO_PDS"),
        };
        const url = `${ORIGIN}/${file.replace(/^functions\//, "").replace(/(\/index)?\.js$/, "")}`;
        const request = new Request(url, { method, headers: { Origin: ORIGIN }, ...(method === "GET" ? {} : { body: "{}" }) });
        const res = await handler({ request, env, params: {}, waitUntil() {} });
        assert.equal(res.status, 403, `${file} ${name} (${method}) answered ${res.status} without a credential`);
        handlers += 1;
      }
    }
  }
  assert.ok(handlers >= 40, `called only ${handlers} handlers`);
});
