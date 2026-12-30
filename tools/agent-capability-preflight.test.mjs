import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { preflight } from "./agent-capability-preflight.mjs";

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "arena-preflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const probes = (docker) => (command, args) => {
  if (command === "docker") {
    assert.deepEqual(args, ["info", "--format", "{{.ServerVersion}}"]);
    return docker;
  }
  return args.includes("--is-inside-work-tree") ? "true" : "abc123";
};

test("preflight checks real workspace writes; denied Docker is reported independently", (t) => {
  const dir = temp(t);
  assert.deepEqual(preflight(dir, { execute: probes(null) }), {
    repo_access: true, workspace_write: true, docker_access: false,
  });
  assert.deepEqual(readdirSync(dir), []);
});

test("Docker server response qualifies Docker access without creating containers", (t) => {
  const dir = temp(t);
  assert.deepEqual(preflight(dir, { execute: probes("28.0.0") }), {
    repo_access: true, workspace_write: true, docker_access: true,
  });
});

test("non-repository and unavailable services fail closed", (t) => {
  const dir = temp(t);
  assert.deepEqual(preflight(dir, { execute: () => null }), {
    repo_access: false, workspace_write: true, docker_access: false,
  });
  assert.deepEqual(preflight(join(dir, "missing")), {
    repo_access: false, workspace_write: false, docker_access: false,
  });
  const file = join(dir, "not-dir");
  writeFileSync(file, "x");
  assert.deepEqual(preflight(file), { repo_access: false, workspace_write: false, docker_access: false });
});

test("a probe exception cannot be mistaken for working Git or Docker", (t) => {
  const dir = temp(t);
  assert.deepEqual(preflight(dir, { execute: () => { throw new Error("blocked"); } }), {
    repo_access: false, workspace_write: true, docker_access: false,
  });
});
