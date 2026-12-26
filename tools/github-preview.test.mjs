import assert from "node:assert/strict";
import test from "node:test";
import { verifyBuild } from "./github-preview.mjs";

const sha = "b".repeat(40);
const release = { revision: sha, dirty: false, id: "2026-01-01T12:00:00Z" };
const meta = encodeURIComponent(release.id);

test("preview matches the checked out revision and the HTML build", () => {
  verifyBuild(sha, release, meta);
});

test("preview rejects a stale, missing, abbreviated or dirty revision", () => {
  for (const revision of ["c".repeat(40), null, sha.slice(0, 7)]) {
    assert.throws(() => verifyBuild(sha, { ...release, revision }, meta), /revision/);
  }
  assert.throws(() => verifyBuild("", { ...release, revision: "" }, meta), /SHA/);
  assert.throws(() => verifyBuild(sha, { ...release, dirty: true }, meta), /dirty/);
});

test("preview rejects a missing build ID or HTML from a different build of the same SHA", () => {
  assert.throws(() => verifyBuild(sha, { ...release, id: "" }, ""), /build ID/);
  assert.throws(() => verifyBuild(sha, release, "previous"), /HTML/);
  assert.throws(() => verifyBuild(sha, release, null), /HTML/);
});
