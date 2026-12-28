import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function command(cwd, exe, args) {
  const result = spawnSync(exe, args, { cwd, encoding: "utf8", env: { ...process.env, GITHUB_SHA: "" } });
  if (result.error) throw result.error;
  return result;
}
test("exact-revision CI artifact roundtrip and fail-closed verification", t => {
  const base = mkdtempSync(join(tmpdir(), "arena-build-artifact-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo"), dir = join(base, "artifact");
  mkdirSync(join(repo, "tools"), { recursive: true });
  cpSync(new URL("./ci-web-artifact.sh", import.meta.url), join(repo, "tools/ci-web-artifact.sh"));
  const git = (...args) => command(repo, "git", args);
  assert.equal(git("init", "-q").status, 0);
  assert.equal(git("-c", "user.name=CI", "-c", "user.email=ci@example.invalid", "commit", "--allow-empty", "-qm", "candidate").status, 0);
  const revision = git("rev-parse", "HEAD").stdout.trim();
  const run = mode => command(repo, "bash", ["tools/ci-web-artifact.sh", mode, dir]);
  const web = join(repo, "web");
  mkdirSync(web);
  const metadata = { revision, dirty: false, id: "build:1" };
  const setMeta = m => writeFileSync(join(web, "build-info.json"), JSON.stringify(m));
  setMeta(metadata);
  writeFileSync(join(web, "index.html"), '<meta name="arena-build" content="build%3A1" />');
  writeFileSync(join(web, "asset.bin"), "pixels");
  let result = run("pack");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(run("unpack").status, 0, "must not overlay stale files");
  rmSync(web, { recursive: true });
  result = run("unpack");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(web, "asset.bin"), "utf8"), "pixels");
  setMeta({ ...metadata, revision: "0".repeat(40) });
  assert.notEqual(run("pack").status, 0, "wrong revision");
  setMeta({ ...metadata, dirty: true });
  assert.notEqual(run("pack").status, 0, "dirty build");
  setMeta({ ...metadata, id: "different" });
  assert.notEqual(run("pack").status, 0, "HTML build mismatch");
  rmSync(web, { recursive: true });
  appendFileSync(join(dir, "web.tar"), "corrupt");
  assert.notEqual(run("unpack").status, 0, "digest corruption");
});
