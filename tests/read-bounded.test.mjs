// readBoundedBytes is the size limit on bodies sent by strangers (#134, #135):
// it must stop reading at the limit, not after buffering everything.
import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedBytes } from "../functions/_lib/read-bounded.js";
import { handleInbox } from "../functions/_lib/activitypub.js";
import { discoverAuthServer } from "../functions/_lib/atproto-oauth.js";

// An endless body that reports how much was pulled from it.
function endless() {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) {
      seen.pulled += 1024;
      controller.enqueue(new Uint8Array(1024).fill(97));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { body, seen };
}

test("returns the bytes at or under the limit, null above it", async () => {
  assert.deepEqual([...(await readBoundedBytes(new Response("abc"), 3))], [97, 98, 99]);
  assert.equal(await readBoundedBytes(new Response("abcd"), 3), null);
  assert.equal((await readBoundedBytes(new Response(null), 3)).length, 0);
  assert.equal(await readBoundedBytes(new Response("é".repeat(2)), 3), null, "counts bytes, not characters");
});

test("cancels an endless body at the limit", async () => {
  const { body, seen } = endless();
  assert.equal(await readBoundedBytes(new Response(body), 10_000), null);
  assert.equal(seen.cancelled, true);
  assert.ok(seen.pulled < 20_000, `pulled ${seen.pulled}`);
});

test("the ActivityPub inbox and ATProto discovery stop reading endless bodies", async () => {
  const inbox = endless();
  const request = new Request("https://aifoc.us/ap/inbox", { method: "POST", body: inbox.body, duplex: "half" });
  await assert.rejects(handleInbox({ SITE_ORIGIN: "https://aifoc.us", READER_DB: {} }, request), (err) => err.status === 413);
  assert.equal(inbox.seen.cancelled, true);

  const remote = endless();
  await assert.rejects(discoverAuthServer("https://pds.example.com", { fetchFn: async () => new Response(remote.body) }));
  assert.equal(remote.seen.cancelled, true);
});
