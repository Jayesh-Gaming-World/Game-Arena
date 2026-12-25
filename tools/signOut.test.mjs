import assert from "node:assert/strict";
import test from "node:test";
import { finishSignOut, PENDING_SIGN_OUT } from "../client/src/signOut.ts";

function fixture() {
  const data = new Map();
  const storage = {
    async setItem(key, value) { data.set(key, value); },
    async removeItem(key) { data.delete(key); },
  };
  return { data, storage };
}

test("offline or lost acknowledgement keeps sign-out pending until successful retry", async () => {
  const { data, storage } = fixture();
  let cleared = false;
  const clear = async () => { cleared = true; };
  await assert.rejects(finishSignOut(storage, async () => {
    assert.equal(data.get(PENDING_SIGN_OUT), "1");
    throw new Error("offline");
  }, clear), /offline/);
  assert.equal(cleared, false);
  assert.equal(data.get(PENDING_SIGN_OUT), "1");
  await finishSignOut(storage, async () => ({ status: "signed_out" }), clear);
  assert.equal(cleared, true);
  assert.equal(data.has(PENDING_SIGN_OUT), false);
});

test("unexpected response or local cleanup failure never unlocks the app", async () => {
  const { data, storage } = fixture();
  await assert.rejects(finishSignOut(storage, async () => ({ status: "unknown" }), assert.fail), /Unconfirmed/);
  assert.equal(data.get(PENDING_SIGN_OUT), "1");
  await assert.rejects(finishSignOut(storage, async () => ({ status: "signed_out" }), async () => {
    throw new Error("device storage");
  }), /device storage/);
  assert.equal(data.get(PENDING_SIGN_OUT), "1");
});

test("a hung request is aborted and can be retried", async () => {
  const { data, storage } = fixture();
  await assert.rejects(finishSignOut(storage, signal => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("timeout")));
  }), assert.fail, 5), /timeout/);
  assert.equal(data.get(PENDING_SIGN_OUT), "1");
});
