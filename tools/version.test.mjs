import test from "node:test";
import assert from "node:assert/strict";
import { buildInfo } from "./build-info.mjs";
import { compareBuilds, shortBuild } from "../client/src/buildStatus.ts";

const current = buildInfo(".", { VERCEL: "1", VERCEL_ENV: "production",
  VERCEL_GIT_COMMIT_SHA: "a".repeat(40), VERCEL_DEPLOYMENT_ID: "dpl_example" });

test("production version metadata excludes unrelated environment values", () => {
  assert.equal(shortBuild(current), "aaaaaaa");
  assert.equal(current.environment, "production");
  assert.equal(current.id, "dpl_example");
  assert.equal(compareBuilds(current, current), "Up to date");
});
test("redeploys and protocol changes are distinct", () => {
  assert.equal(compareBuilds(current, { ...current, id: "different" }), "Update available");
  assert.equal(compareBuilds(current, { ...current, protocol: 2 }), "Version mismatch");
});
test("missing metadata never implies a match", () => {
  assert.equal(compareBuilds(current, {}), "Cannot verify");
  assert.equal(compareBuilds(current, { ...current, revision: null, id: null }), "Cannot verify");
  assert.equal(compareBuilds(current, { ...current, id: null }), "Up to date");
});
test("local uncommitted builds are marked and cannot match by SHA alone", () => {
  const local = buildInfo(".", { ARENA_SHA: current.revision, ARENA_DIRTY: "1" });
  assert.equal(shortBuild(local), "aaaaaaa*");
  assert.equal(compareBuilds(local, { ...current, id: null }), "Cannot verify");
});
