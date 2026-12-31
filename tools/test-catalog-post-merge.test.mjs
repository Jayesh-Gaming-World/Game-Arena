import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { checkGeneratedCatalog, validateCatalog } from "./check-test-catalog.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");

test("the generator check passes on this repository and leaves the committed catalog untouched", () => {
  const before = read("backend/app/test_suites_catalog.json");
  const result = checkGeneratedCatalog();
  assert.equal(result.ok, true, result.problems.join("\n"));
  assert.ok(result.catalog.total_suites > 0);
  assert.equal(read("backend/app/test_suites_catalog.json"), before);
  const cli = spawnSync(process.execPath, ["tools/check-test-catalog.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /Test catalog generator check passed/);
});

test("the generator check fails when a suite definition points at a missing file", () => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-check-broken-"));
  try {
    for (const p of ["tools", "backend/tests", "backend/app"]) mkdirSync(join(dir, p), { recursive: true });
    const generator = read("tools/generate-test-catalog.mjs");
    const broken = generator.replace(/files: \["([^"]+\.browser\.mjs)"/, 'files: ["tools/does-not-exist.browser.mjs"');
    assert.notEqual(broken, generator, "fixture rewrites a browser suite file");
    writeFileSync(join(dir, "tools/generate-test-catalog.mjs"), broken);
    const result = checkGeneratedCatalog({ repoRoot: dir, generator: join(dir, "tools/generate-test-catalog.mjs") });
    assert.equal(result.ok, false);
    assert.match(result.problems.join("\n"), /generator exited/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateCatalog reports inconsistent counts, duplicates and unknown suite types", () => {
  const good = {
    repository: "r", suite_types: [{ id: "unit" }], total_suites: 1, total_tests: 1,
    suites: [{ suite_name: "a", suite_type: "unit", test_count: 1, tests: [{ test_id: "t", file_path: "f" }] }],
  };
  assert.deepEqual(validateCatalog(good, { suiteTypeIds: new Set(["unit"]) }), []);
  assert.match(validateCatalog({ ...good, total_tests: 2 }).join(), /total_tests/);
  assert.match(validateCatalog({ ...good, total_suites: 3 }).join(), /total_suites/);
  assert.match(validateCatalog({ ...good, suites: [...good.suites, ...good.suites], total_suites: 2, total_tests: 2 }).join(), /duplicate suite/);
  assert.match(validateCatalog(good, { suiteTypeIds: new Set(["ui"]) }).join(), /unknown suite_type/);
  assert.match(validateCatalog({ ...good, suites: [{ ...good.suites[0], test_count: 5 }] }).join(), /test_count/);
  assert.deepEqual(validateCatalog(null), ["catalog is not a JSON object"]);
});

test("security checks the generator on every run, independent of the Node test scope", () => {
  const lobby = read(".github/workflows/lobby-smoke.yml");
  const step = lobby.split("- name: Check the test catalog generator")[1]?.split("- name:")[0] ?? "";
  assert.match(step, /run: node tools\/check-test-catalog\.mjs/);
  assert.doesNotMatch(step, /if:/);
});

test("main regenerates without secrets and only the publisher uses the App token", () => {
  const doc = yaml.load(read(".github/workflows/test-catalog-post-merge.yml"));
  const on = doc.on ?? doc[true];
  assert.deepEqual(Object.keys(on).sort(), ["workflow_call"]);
  const caller = yaml.load(read(".github/workflows/lobby-smoke.yml")).jobs["post-merge-test-catalog"];
  assert.equal(caller.uses, "./.github/workflows/test-catalog-post-merge.yml");
  assert.deepEqual(Object.keys(on.workflow_call.secrets).sort(), ["CATALOG_APP_ID", "CATALOG_APP_PRIVATE_KEY"]);
  assert.deepEqual(caller.secrets, Object.fromEntries(
    Object.keys(on.workflow_call.secrets).map((name) => [name, "$" + "{{ secrets." + name + " }}"]),
  ));
  assert.deepEqual(caller.permissions, { contents: "read" });
  const catalog = doc.jobs["regenerate-test-catalog"];
  assert.equal(catalog.concurrency.group, "test-catalog-main");
  assert.equal(catalog.concurrency["cancel-in-progress"], false);
  assert.match(catalog["continue-on-error"], /github\.event_name == 'push'/);
  const steps = catalog.steps;
  const token = steps.find((s) => s.uses === "actions/create-github-app-token@v1");
  assert.ok(token, "creates an App token");
  assert.equal(token.with["app-id"], "$" + "{{ secrets.CATALOG_APP_ID }}");
  assert.equal(token.with["private-key"], "$" + "{{ secrets.CATALOG_APP_PRIVATE_KEY }}");
  const [source, checkout] = steps.filter((s) => String(s.uses).startsWith("actions/checkout@"));
  assert.equal(source.with.ref, "$" + "{{ github.sha }}");
  assert.equal(source.with["persist-credentials"], false);
  const generate = steps.find((s) => s.run?.includes("checkGeneratedCatalog"));
  const upload = steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
  assert.ok(generate && upload && steps.indexOf(generate) < steps.indexOf(upload));
  assert.ok(steps.indexOf(upload) < steps.indexOf(token));
  for (const step of steps.slice(0, steps.indexOf(upload) + 1)) assert.equal(step.if, undefined);
  assert.equal(checkout.with.ref, source.with.ref);
  assert.equal(token.if, "steps.creds.outputs.configured == 'true'");
  assert.equal(steps.at(-1).if, token.if);
  assert.equal(steps.at(-1).env.VERIFIED_SHA, source.with.ref);
  assert.equal(steps.at(-1).env.VERIFIED_CATALOG, upload.with.path);
  assert.match(checkout.with.token, /steps\.app-token\.outputs\.token/);
  assert.ok(steps.some((s) => s.run === "bash tools/regenerate-test-catalog-post-merge.sh"));
  assert.ok(existsSync(join(root, "tools/regenerate-test-catalog-post-merge.sh")));
});

const SCRIPT = fileURLToPath(new URL("./regenerate-test-catalog-post-merge.sh", import.meta.url));
const CATALOG = "backend/app/test_suites_catalog.json";

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  assert.equal(r.status, 0, "git " + args.join(" ") + ": " + r.stderr);
  return r.stdout.trim();
}

// A fake generator writes the sorted list of tools/*.test.mjs names, so the
// catalog changes exactly when the test files change.
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "catalog-post-merge-"));
  const remote = join(dir, "remote.git");
  const seed = join(dir, "seed");
  git(dir, "init", "--quiet", "--bare", "-b", "main", remote);
  git(dir, "init", "--quiet", "-b", "main", seed);
  git(seed, "config", "user.name", "seed");
  git(seed, "config", "user.email", "seed@example.invalid");
  mkdirSync(join(seed, "tools"));
  mkdirSync(join(seed, "backend/app"), { recursive: true });
  writeFileSync(join(seed, "tools/generate-test-catalog.mjs"),
    'import { readdirSync, writeFileSync } from "node:fs";\n' +
    'const files = readdirSync("tools").filter((f) => f.endsWith(".test.mjs")).sort();\n' +
    'if (files.includes("broken.test.mjs")) { console.error("broken suite"); process.exit(1); }\n' +
    'writeFileSync(process.argv[2] || "backend/app/test_suites_catalog.json", JSON.stringify({ files }, null, 2) + "\\n");\n');
  writeFileSync(join(seed, "tools/a.test.mjs"), "// a\n");
  writeFileSync(join(seed, CATALOG), JSON.stringify({ files: ["a.test.mjs"] }, null, 2) + "\n");
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "initial");
  git(seed, "remote", "add", "origin", remote);
  git(seed, "push", "--quiet", "origin", "main");
  const work = join(dir, "work");
  git(dir, "clone", "--quiet", remote, work);
  return { dir, remote, seed, work };
}

function runJob(work, env = {}) {
  return spawnSync("bash", [SCRIPT], {
    cwd: work, encoding: "utf8",
    env: { ...process.env, EVENT_NAME: "push", BEFORE_SHA: "", ...env },
  });
}

function mainLog(remote) {
  return git(remote, "log", "--format=%s", "main").split("\n");
}

function mergeTest(seed, name, message = "merge " + name) {
  writeFileSync(join(seed, "tools/" + name), "// " + name + "\n");
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", message);
  git(seed, "push", "--quiet", "origin", "main");
  return git(seed, "rev-parse", "HEAD");
}

test("post-merge job commits the regenerated catalog only when it changed", () => {
  const { dir, remote, seed, work } = makeRepo();
  try {
    const before = git(remote, "rev-parse", "main");
    let r = runJob(work, { BEFORE_SHA: before });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(git(remote, "rev-parse", "main"), before, "no commit when the catalog is current");

    const merged = mergeTest(seed, "b.test.mjs");
    r = runJob(work, { BEFORE_SHA: before });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.notEqual(git(remote, "rev-parse", "main"), merged);
    assert.equal(mainLog(remote)[0], "chore: regenerate test catalog [catalog-bot]");
    assert.deepEqual(git(remote, "show", "--format=", "--name-only", "main").split("\n"), [CATALOG]);
    assert.deepEqual(JSON.parse(git(remote, "show", "main:" + CATALOG)).files, ["a.test.mjs", "b.test.mjs"]);
    assert.equal(git(remote, "log", "-1", "--format=%an", "main"), "game-arena-grok-bot[bot]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("post-merge job does not loop on its own catalog commit", () => {
  const { dir, remote, seed, work } = makeRepo();
  try {
    const before = git(remote, "rev-parse", "main");
    mergeTest(seed, "b.test.mjs");
    assert.equal(runJob(work, { BEFORE_SHA: before }).status, 0);
    const catalogCommit = git(remote, "rev-parse", "main");
    const r = runJob(work, { BEFORE_SHA: git(remote, "rev-parse", "main^") });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /own catalog commit|changed only/);
    assert.equal(git(remote, "rev-parse", "main"), catalogCommit);
    assert.equal(mainLog(remote).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manual dispatch regenerates even when main's head is a catalog commit", () => {
  const { dir, remote, seed, work } = makeRepo();
  try {
    mergeTest(seed, "b.test.mjs");
    assert.equal(runJob(work).status, 0);
    // Simulate the catalog going stale without a new merge, then dispatch.
    git(seed, "pull", "--quiet", "origin", "main");
    writeFileSync(join(seed, CATALOG), "{}\n");
    git(seed, "commit", "--quiet", "-am", "chore: regenerate test catalog [catalog-bot]");
    git(seed, "push", "--quiet", "origin", "main");
    const r = runJob(work, { EVENT_NAME: "workflow_dispatch" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(git(remote, "show", "main:" + CATALOG)).files, ["a.test.mjs", "b.test.mjs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a push race re-fetches main and regenerates from scratch without merging", () => {
  const { dir, remote, seed, work } = makeRepo();
  try {
    mergeTest(seed, "b.test.mjs");
    // A pre-push hook on the working clone lands another merge on main once,
    // so the job's first push is rejected as a race.
    const hook = join(work, ".git/hooks/pre-push");
    writeFileSync(hook,
      "#!/usr/bin/env bash\n" +
      "if [ ! -f ../raced ]; then\n  touch ../raced\n" +
      "  git -C ../seed pull --quiet origin main\n" +
      "  echo '// c' > ../seed/tools/c.test.mjs\n" +
      "  git -C ../seed add -A && git -C ../seed commit --quiet -m 'merge c'\n" +
      "  git -C ../seed push --quiet origin main\n" +
      "fi\n", { mode: 0o755 });
    const r = runJob(work);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /moved during the push/);
    assert.deepEqual(JSON.parse(git(remote, "show", "main:" + CATALOG)).files, ["a.test.mjs", "b.test.mjs", "c.test.mjs"]);
    const log = mainLog(remote);
    assert.deepEqual(log, ["chore: regenerate test catalog [catalog-bot]", "merge c", "merge b.test.mjs", "initial"]);
    assert.equal(git(remote, "log", "-1", "--format=%p", "main").split(" ").length, 1, "no merge commit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing generator fails the job and pushes nothing", () => {
  const { dir, remote, seed, work } = makeRepo();
  try {
    mergeTest(seed, "broken.test.mjs");
    const head = git(remote, "rev-parse", "main");
    const r = runJob(work);
    assert.notEqual(r.status, 0);
    assert.equal(git(remote, "rev-parse", "main"), head);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish only the validated artifact for the current main commit", () => {
  const { dir, remote, seed, work } = makeRepo();
  try {
    const before = git(remote, "rev-parse", "main");
    const path = join(dir, "verified.json");
    writeFileSync(path, '{"verified":true}\n');
    const current = mergeTest(seed, "another.test.mjs");
    const stale = runJob(work, { VERIFIED_SHA: before, VERIFIED_CATALOG: path });
    assert.equal(stale.status, 0, stale.stderr);
    assert.equal(git(remote, "rev-parse", "main"), current);
    const result = runJob(work, { VERIFIED_SHA: current, VERIFIED_CATALOG: path });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(git(remote, "show", "main:" + CATALOG)), { verified: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
