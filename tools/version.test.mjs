import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { buildInfo } from "./build-info.mjs";
import { compareBuilds, environmentLabel, shortBuild } from "../client/src/buildStatus.ts";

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

test("container build reads loose, packed and detached Git revisions without Git", (t) => {
  const source = mkdtempSync(join(tmpdir(), "arena-build-"));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const gitDir = join(source, ".git");
  mkdirSync(join(gitDir, "refs/heads"), { recursive: true });
  const build = (env = {}) => buildInfo(source, { ARENA_BUILD_SOURCE: source, ...env });
  assert.equal(build().revision, null);
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(gitDir, "packed-refs"), current.revision + " refs/heads/main\n");
  assert.equal(build().revision, current.revision);
  const loose = "b".repeat(40);
  writeFileSync(join(gitDir, "refs/heads/main"), loose + "\n");
  assert.equal(build().revision, loose);
  assert.equal(build({ ARENA_SHA: current.revision }).revision, current.revision);
  writeFileSync(join(gitDir, "HEAD"), current.revision + "\n");
  assert.equal(build().revision, current.revision);
  writeFileSync(join(gitDir, "HEAD"), "invalid");
  assert.equal(build().revision, null);
});

test("production keeps its label before and after a new deployment", () => {
  const stale = { ...current, id: "old", revision: "6e17e0d", environment: "local" };
  assert.equal(compareBuilds(stale, current), "Update available");
  assert.equal(shortBuild(stale), "6e17e0d");
  for (const host of ["game-arena-live.vercel.app", "game-arena-venkat.vercel.app"]) {
    assert.equal(environmentLabel(stale.environment, host), "PROD");
    assert.equal(environmentLabel(stale.environment, host, current.environment), "PROD");
  }
  assert.equal(environmentLabel("local", "arena.example", "production"), "PROD");
});

test("preview and local labels stay distinct", () => {
  assert.equal(environmentLabel("local", "arena-git-test-team.vercel.app"), "PREVIEW");
  assert.equal(environmentLabel("local", "arena-123.vercel.app", "preview"), "PREVIEW");
  assert.equal(environmentLabel("preview", "preview.example"), "PREVIEW");
  assert.equal(environmentLabel("local", "localhost"), "LOCAL");
  assert.equal(environmentLabel("local", "127.0.0.1"), "LOCAL");
});
