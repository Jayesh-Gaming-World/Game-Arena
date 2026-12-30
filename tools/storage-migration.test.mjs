import assert from "node:assert/strict";
import test from "node:test";
import { prepareStorage, LEGACY_WEB_SESSION } from "../client/src/storageKeys.ts";
import { finishSignOut, PENDING_SIGN_OUT } from "../client/src/signOut.ts";

const old = "mini-basketball-";
const current = "Game-Arena-";

function store(values = {}) {
  const data = new Map(Object.entries(values));
  return {
    data,
    async getItem(key) { return data.get(key) ?? null; },
    async setItem(key, value) { data.set(key, value); },
    async removeItem(key) { data.delete(key); },
  };
}

test("migration preserves preferences and offline shots, including empty values, and can run twice", async () => {
  const saved = { name: "Ada", api: "", "cookie-choice": "declined", "pending-shots": '[{"event_id":"one"}]' };
  const entries = prefix => Object.entries(saved).map(([k, v]) => [prefix + k, v]);
  const local = store({ ...Object.fromEntries(entries(old)), "arena-guest-id": "same" });
  for (let pass = 0; pass < 2; pass++) {
    assert.equal(await prepareStorage(local), false);
    assert.deepEqual(local.data, new Map([...entries(current), ["arena-guest-id", "same"]]));
  }
});

test("a failed copy or cleanup can retry without losing the old values or overwriting newer choices", async () => {
  const local = store({ [old + "name"]: "Ada" });
  const fail = async () => { throw Error("storage failure"); };
  await assert.rejects(prepareStorage({ ...local, setItem: fail }), /storage failure/);
  assert.equal(local.data.get(old + "name"), "Ada");
  await assert.rejects(prepareStorage({ ...local, removeItem: fail }), /storage failure/);
  assert.equal(local.data.get(current + "name"), "Ada");
  local.data.set(current + "name", "");
  await prepareStorage(local);
  assert.deepEqual(local.data, new Map([[current + "name", ""]]));
});

test("pending sign-out blocks profile restoration and a stale native token cannot return after logout", async () => {
  const local = store({ [old + "sign-out-pending"]: "1", [PENDING_SIGN_OUT]: "0" });
  const secure = store({ [old + "session"]: "stale", [current + "session"]: "latest" });
  assert.equal(PENDING_SIGN_OUT, current + "sign-out-pending");
  assert.equal(await prepareStorage(local, secure), true);
  assert.deepEqual(local.data, new Map([[PENDING_SIGN_OUT, "1"]]));
  assert.deepEqual(secure.data, new Map([[current + "session", "latest"]]));
  await finishSignOut(local, async () => ({ status: "signed_out" }), () => secure.removeItem(current + "session"));
  assert.equal(await prepareStorage(local, secure), false);
  assert.equal(secure.data.size, 0);
});

test("native sessions move only in secure storage and web credentials stay for the existing cookie exchange", async () => {
  const local = store({ [old + "session"]: "web" });
  const secure = store({ [old + "session"]: "native" });
  await prepareStorage(local, secure);
  assert.deepEqual(secure.data, new Map([[current + "session", "native"]]));
  await prepareStorage(local);
  assert.deepEqual(local.data, new Map([[LEGACY_WEB_SESSION, "web"]]));
});

test("a secure-store cleanup failure cannot clear a pending logout or let startup continue", async () => {
  const local = store({ [old + "sign-out-pending"]: "1" });
  const secure = store({ [old + "session"]: "native" });
  const locked = { ...secure, async removeItem() { throw Error("locked"); } };
  await assert.rejects(prepareStorage(local, locked), /locked/);
  assert.equal(local.data.get(PENDING_SIGN_OUT), "1");
  assert.equal(secure.data.get(old + "session"), "native");
  assert.equal(await prepareStorage(local, secure), true);
  assert.deepEqual(secure.data, new Map([[current + "session", "native"]]));
});
