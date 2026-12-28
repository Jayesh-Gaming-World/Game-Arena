import test from "node:test";
import assert from "node:assert/strict";
import { checkGameDownloadUpdate } from "../client/src/buildStatus.ts";

const old = "2026-12-28T10:08:57.548Z";
const current = "2026-12-28T11:10:05.966Z";
const reply = id => async (url, options) => {
  assert.equal(url, "/api/version");
  assert.equal(options.cache, "no-store");
  assert.equal(options.mode, "same-origin");
  assert.equal(options.credentials, "omit");
  return { ok: true, json: async () => ({ id }) };
};
const signal = () => new AbortController().signal;

test("game download recovery recognizes a different deployed build and decodes document metadata", async () => {
  assert.equal(await checkGameDownloadUpdate(encodeURIComponent(old), signal(), reply(current)), true);
  assert.equal(await checkGameDownloadUpdate(encodeURIComponent(current), signal(), reply(current)), false);
});

test("missing, malformed, offline and failed version responses retain normal retry", async () => {
  for (const loaded of [null, "", "%invalid"]) {
    let calls = 0;
    assert.equal(await checkGameDownloadUpdate(loaded, signal(), async () => { calls++; }), false);
    assert.equal(calls, 0, "Invalid document metadata must not request a version");
  }
  for (const id of [null, undefined, "", " ", 42]) {
    assert.equal(await checkGameDownloadUpdate(encodeURIComponent(old), signal(), reply(id)), false);
  }
  for (const fetcher of [async () => { throw new Error("offline"); }, async () => ({ ok: false }), async () => ({ ok: true, json: async () => { throw Error("invalid JSON"); } })]) {
    assert.equal(await checkGameDownloadUpdate(encodeURIComponent(old), signal(), fetcher), false);
  }
});

test("cancelled version checks cannot trigger stale recovery", async () => {
  const request = new AbortController();
  assert.equal(await checkGameDownloadUpdate(encodeURIComponent(old), request.signal, async () => {
    return { ok: true, json: async () => { request.abort(); return { id: current }; } };
  }), false);
});
