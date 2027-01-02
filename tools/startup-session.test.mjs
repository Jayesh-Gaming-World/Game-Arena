import assert from "node:assert/strict";
import test from "node:test";
import { mayHaveAccount, restoreStartupSession } from "../client/src/startupSession.ts";

const failure = status => Object.assign(new Error("HTTP " + status), { status });
const fast = { attemptMs: 50, totalMs: 1000, pausesMs: [1, 1] };

test("a temporary failure is retried and restores the account", async () => {
  let calls = 0;
  const session = await restoreStartupSession(async () => {
    calls += 1;
    if (calls === 1) throw failure(503);
    return { display_name: "Ada" };
  }, fast);
  assert.deepEqual(session, { status: "signed-in", profile: { display_name: "Ada" } });
  assert.equal(calls, 2);
});

test("only a 401 signs the player out, without a retry", async () => {
  let calls = 0;
  const session = await restoreStartupSession(async () => { calls += 1; throw failure(401); }, fast);
  assert.deepEqual(session, { status: "signed-out" });
  assert.equal(calls, 1);
});

test("a 401 after a temporary failure still signs the player out", async () => {
  let calls = 0;
  const session = await restoreStartupSession(async () => { calls += 1; throw failure(calls === 1 ? 503 : 401); }, fast);
  assert.equal(session.status, "signed-out");
});

test("other failures end as unavailable, never signed out", async () => {
  for (const error of [failure(403), failure(429), failure(500), failure(503), new TypeError("Failed to fetch")]) {
    let calls = 0;
    const session = await restoreStartupSession(async () => { calls += 1; throw error; }, fast);
    assert.equal(session.status, "unavailable", error.message);
    assert.equal(calls, 3, error.message);
  }
});

test("a hanging request is aborted and cannot hold startup", async () => {
  const signals = [];
  const session = await restoreStartupSession(signal => {
    signals.push(signal);
    return new Promise(() => {});
  }, { attemptMs: 10, totalMs: 1000, pausesMs: [1] });
  assert.equal(session.status, "unavailable");
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true]);
});

test("the total limit stops retries that would start too late", async () => {
  let calls = 0;
  const session = await restoreStartupSession(async () => { calls += 1; throw failure(503); },
    { attemptMs: 50, totalMs: 40, pausesMs: [60, 60] });
  assert.equal(session.status, "unavailable");
  assert.equal(calls, 1);
});

test("an empty pause list makes one attempt, for guests starting offline", async () => {
  let calls = 0;
  await restoreStartupSession(async () => { calls += 1; throw failure(503); }, { ...fast, pausesMs: [] });
  assert.equal(calls, 1);
});

test("the last confirmed answer decides, then the saved name and guest choice", () => {
  assert.equal(mayHaveAccount("account", { name: "Ada", guestChosen: true }), true, "a guest who later signed in");
  assert.equal(mayHaveAccount("guest", { name: "Ada", guestChosen: false }), false);
  assert.equal(mayHaveAccount("", { name: "Ada", guestChosen: false }), true);
  assert.equal(mayHaveAccount("", { name: "Ada", guestChosen: true }), false);
  assert.equal(mayHaveAccount("", { name: "", guestChosen: false }), false);
});
