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

import { execFileSync } from "node:child_process";
import { githubCommitCount, localCommitCount, withCommitCount } from "./build-info.mjs";
import { pendingUpdates, updateStatusLabel } from "../client/src/buildStatus.ts";

const linkTo = (page) => `<https://api.github.com/repositories/1/commits?sha=${"a".repeat(40)}&per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/commits?sha=${"a".repeat(40)}&per_page=1&page=${page}>; rel="last"`;

test("pending updates use the commit-count difference between client and server builds", () => {
  const loaded = { ...current, commitCount: 410 };
  const latest = { ...current, id: "newer", commitCount: 415 };
  assert.equal(compareBuilds(loaded, latest), "Update available");
  assert.equal(pendingUpdates(loaded, latest, 1), 5);
  assert.equal(updateStatusLabel("Update available", pendingUpdates(loaded, latest, 1)), "Update available (5)");
});

test("pending updates never show (0) and fall back to observed newer builds", () => {
  const loaded = { ...current, commitCount: 410 };
  // Same commit redeployed, or a rollback: the server count is not ahead.
  assert.equal(pendingUpdates(loaded, { ...current, id: "redeploy", commitCount: 410 }, 1), 1);
  assert.equal(pendingUpdates(loaded, { ...current, id: "older", commitCount: 405 }, 2), 2);
  // Missing or invalid counts on either side.
  for (const bad of [null, undefined, 0, -3, 1.5, "415"]) {
    assert.equal(pendingUpdates(loaded, { ...current, id: "newer", commitCount: bad }, 1), 1);
    assert.equal(pendingUpdates({ ...current, commitCount: bad }, { ...current, commitCount: 415 }, 3), 3);
  }
  assert.equal(pendingUpdates(loaded, { ...current, commitCount: null }, 0), null);
  assert.equal(updateStatusLabel("Update available", null), "Update available");
  assert.equal(updateStatusLabel("Update available", 0), "Update available");
  assert.equal(updateStatusLabel("Up to date", 4), "Up to date");
  assert.equal(updateStatusLabel("Version mismatch", 4), "Version mismatch");
});

test("commit counts ignore shallow clones and read full history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "arena-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  for (const n of [1, 2, 3]) {
    writeFileSync(join(dir, "f.txt"), String(n));
    git("add", ".");
    git("commit", "-q", "-m", "c" + n);
  }
  assert.equal(localCommitCount(dir, null), 3);
  const shallow = mkdtempSync(join(tmpdir(), "arena-shallow-"));
  t.after(() => rmSync(shallow, { recursive: true, force: true }));
  execFileSync("git", ["clone", "-q", "--depth", "1", "file://" + dir, shallow], { stdio: "pipe" });
  assert.equal(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: shallow, encoding: "utf8" }).trim(), "1");
  assert.equal(localCommitCount(shallow, null), null);
  // No Git repository at all (Docker build context without objects).
  const bare = mkdtempSync(join(tmpdir(), "arena-nogit-"));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  assert.equal(localCommitCount(bare, null), null);
});

test("GitHub commit count reads the last page of the commits listing", async () => {
  const sha = "a".repeat(40);
  const reply = (link, body = [], ok = true) => async (url) => {
    assert.match(url, new RegExp(`sha=${sha}&per_page=1$`));
    return { ok, headers: new Headers(link ? { link } : {}), json: async () => body };
  };
  assert.equal(await githubCommitCount(sha, reply(linkTo(458))), 458);
  assert.equal(await githubCommitCount(sha, reply("", [{}])), 1);
  assert.equal(await githubCommitCount(sha, reply(linkTo(458), [], false)), null);
  assert.equal(await githubCommitCount(sha, async () => { throw new Error("offline"); }), null);
  assert.equal(await githubCommitCount(null, reply(linkTo(3))), null);
});

test("build metadata records a reliable commit count or null", async () => {
  const build = { ...current };
  const shallowRun = (_cmd, args) => args.includes("--is-shallow-repository")
    ? { status: 0, stdout: "true\n" } : { status: 0, stdout: "1\n" };
  const fullRun = (_cmd, args) => args.includes("--is-shallow-repository")
    ? { status: 0, stdout: "false\n" } : { status: 0, stdout: "458\n" };
  const github = async () => ({ ok: true, headers: new Headers({ link: linkTo(458) }), json: async () => [] });
  const offline = async () => { throw new Error("offline"); };
  assert.equal((await withCommitCount(build, ".", {}, { run: fullRun, fetch: offline })).commitCount, 458);
  assert.equal((await withCommitCount(build, ".", {}, { run: shallowRun, fetch: github })).commitCount, 458);
  assert.equal((await withCommitCount(build, ".", {}, { run: shallowRun, fetch: offline })).commitCount, null);
  assert.equal((await withCommitCount(build, ".", { ARENA_COMMIT_COUNT: "77" }, { run: shallowRun, fetch: offline })).commitCount, 77);
  assert.equal((await withCommitCount({ ...build, revision: null }, ".", {}, { run: shallowRun, fetch: github })).commitCount, null);
  assert.equal((await withCommitCount(build, ".", { ARENA_COMMIT_COUNT_OFFLINE: "1" }, { run: shallowRun, fetch: github })).commitCount, null);
});
