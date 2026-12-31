
// Feedback #237: mandatory-first CI with a dynamic browser matrix.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { BROWSER_CHECKS, LOBBY_MATRIX, affectedChecks, fullPlan, planOutputs } from "./ci-affected-checks.mjs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const workflow = read(".github/workflows/lobby-smoke.yml");
// Feedback #371: browser suites run in a separate workflow.
const browserWorkflow = read(".github/workflows/browser-tests.yml");
const loadYaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml").load;
const MANDATORY = ["enforce-rules", "security", "game-performance", "watchdog"];

function job(name) {
  const start = workflow.search(new RegExp("\\n  " + name + ":\\n"));
  assert.ok(start >= 0, "missing job " + name);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [A-Za-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function browserJob(name) {
  const start = browserWorkflow.search(new RegExp("\\n  " + name + ":\\n"));
  assert.ok(start >= 0, "missing browser workflow job " + name);
  const rest = browserWorkflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [A-Za-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function plan(args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-plan-"));
  const output = join(dir, "out");
  const result = spawnSync(process.execPath, ["tools/ci-affected-checks.mjs", "--plan", ...args], {
    cwd: new URL(".", root), encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output, ...env },
  });
  const text = existsSync(output) ? readFileSync(output, "utf8") : "";
  return { status: result.status, stdout: result.stdout, outputs: Object.fromEntries(text.trim().split("\n").filter(Boolean).map(line => { const i = line.indexOf("="); return [line.slice(0, i), line.slice(i + 1)]; })) };
}

test("enforce-rules and security run once, inside the unified Lobby startup workflow", () => {
  const files = readdirSync(new URL(".github/workflows/", root)).filter(name => /\.ya?ml$/.test(name));
  const expectedFiles = ["browser-tests.yml", "enforce-rules-review.yml", "isolated-preview.yml", "lobby-smoke.yml", "maintainer-approval-label.yml", "multiplayer-browser.yml", "pr-owner-labels.yml", "test-catalog-post-merge.yml"];
  // The conflict-draft workflow is proposed separately; include it once installed.
  if (files.includes("conflict-draft.yml")) expectedFiles.push("conflict-draft.yml");
  assert.deepEqual(files.sort(), expectedFiles.sort());
  for (const name of ["lobby", "browser", "multiplayer", "preview", "manual-browser-build"]) {
    assert.doesNotMatch(workflow, new RegExp("\n  " + name + ":\n"), name + " moved to browser-tests.yml");
  }
  for (const name of MANDATORY) assert.match(workflow, new RegExp("\\n  " + name + ":\\n"), name);
  assert.match(job("enforce-rules"), /^    name: enforce-rules$/m);
  assert.match(job("enforce-rules"), /node tools\/check_pr_rules\.mjs/);
  assert.match(job("security-backend"), /bash tools\/test-backend\.sh/);
  assert.match(job("security-node"), /node --test tools\/\*\.test\.mjs/);
  // enforce-rules still re-runs when a pull request title or body is edited.
  assert.match(workflow, /types: \[opened, edited, synchronize, reopened, ready_for_review\]/);
  assert.match(workflow, /^  pull-requests: read$/m);
  assert.match(job("enforce-rules"), /github\.event_name == 'pull_request'/);
});

test("the plan job outputs a dynamic matrix and the empty-matrix flag", () => {
  const p = job("plan");
  assert.match(p, /fetch-depth: 0/);
  assert.match(p, /node tools\/ci-affected-checks\.mjs --plan/);
  for (const key of ["matrix", "has_suites", "browser"]) assert.match(p, new RegExp("^      " + key + ": \\$\\{\\{ steps\\.plan\\.outputs\\." + key + " \\}\\}$", "m"));
  assert.doesNotMatch(p, /npm ci|setup-node/, "the plan job must stay fast and install nothing");
});

test("the browser matrix is dynamic, capped at 4, and runs in the separate browser workflow", () => {
  const lobby = browserJob("lobby");
  assert.match(lobby, /^    name: \$\{\{ matrix\.check \}\}$/m);
  assert.match(lobby, /needs: \[resolve-ref, plan, browser-build\]/);
  assert.doesNotMatch(lobby, /ci-admission/);
  assert.match(lobby, /^      max-parallel: \$\{\{ github\.event_name == 'pull_request' && 4 \|\| 4 \}\}$/m);
  assert.match(lobby, /fail-fast: false/);
  assert.match(lobby, /matrix: \$\{\{ fromJson\(needs\.plan\.outputs\.matrix\) \}\}/);
  assert.match(lobby, /needs\.plan\.outputs\.has_suites == 'true'/);
  for (const name of MANDATORY) assert.doesNotMatch(lobby, new RegExp("needs\\." + name + "\\.result"), name);
  assert.doesNotMatch(lobby, /steps\.affected/, "suites left out of the matrix never boot a runner");
  assert.doesNotMatch(lobby, /- check: /);
});

test("the browser startup check is planned and runs in the separate browser workflow", () => {
  const browser = browserJob("browser");
  assert.match(browser, /needs: \[resolve-ref, plan\]/);
  assert.doesNotMatch(browser, /ci-admission/);
  for (const name of MANDATORY) assert.doesNotMatch(browser, new RegExp("needs\\." + name + "\\.result"), name);
  assert.match(browser, /needs\.plan\.outputs\.browser == 'true'/);
  assert.doesNotMatch(browser, /steps\.affected/);
  assert.doesNotMatch(browser, /node tools\/rollback\.mjs/);
  assert.match(job("production-alias"), /node tools\/rollback\.mjs/);
});

test("no workflow cancels superseded runs on main", () => {
  for (const name of readdirSync(new URL(".github/workflows/", root))) {
    const text = read(".github/workflows/" + name);
    if (name === "conflict-draft.yml") {
      // The conflict-draft backstop has its own group, shared with no other
      // workflow. It cancels only pull request runs through the API (tested in
      // tools/conflict-draft.test.mjs), never a main run.
      const doc = loadYaml(text);
      assert.equal(doc.concurrency.group, "conflict-draft-backstop");
      assert.equal(doc.concurrency["cancel-in-progress"], false);
      assert.equal((doc.on ?? doc[true]).pull_request, undefined);
      continue;
    }
    if (name === "browser-tests.yml") {
      // Feedback #371: the browser workflow has its own group and never
      // cancels a run, so it cannot cancel a main run.
      const doc = loadYaml(text);
      assert.equal(doc.concurrency.group, "browser-tests");
      assert.equal(doc.concurrency["cancel-in-progress"], false);
      continue;
    }
    if (name === "enforce-rules-review.yml") {
      // Feedback #365: review runs use their own group and never cancel a run.
      const doc = loadYaml(text);
      assert.equal(doc.concurrency.group, "enforce-rules-review-" + "$" + "{{ github.event.pull_request.number }}-" + "$" + "{{ github.run_id }}");
      assert.equal(doc.concurrency["cancel-in-progress"], false);
      continue;
    }
    if (name === "pr-owner-labels.yml") {
      const doc = loadYaml(text);
      const ownerLabels = doc.jobs["pr-owner-labels"];
      const mainOwnerLabels = loadYaml(workflow).jobs["post-merge-owner-labels"];
      assert.equal(ownerLabels.concurrency.group, "pr-owner-labels");
      assert.equal(ownerLabels.concurrency["cancel-in-progress"], false);
      assert.deepEqual(mainOwnerLabels.concurrency, ownerLabels.concurrency);
      continue;
    }
    if (name === "maintainer-approval-label.yml") {
      // Its own groups, and it never cancels a run.
      const doc = loadYaml(text);
      const groups = [...doc.concurrency.group.matchAll(/'([^']*)'/g)].map(m => m[1]).filter(s => s.includes('{0}'));
      assert.equal(groups.length, 2);
      for (const group of groups) assert.match(group, /^maintainer-approval-label-/);
      assert.equal(doc.concurrency["cancel-in-progress"], false);
      continue;
    }
    if (name === "test-catalog-post-merge.yml") {
      // Feedback #379: the post-merge catalog job runs one at a time in its own
      // group and never cancels a run, so it cannot cancel a main run.
      const doc = loadYaml(text);
      const catalog = doc.jobs["regenerate-test-catalog"];
      assert.equal(catalog.concurrency.group, "test-catalog-main");
      assert.equal(catalog.concurrency["cancel-in-progress"], false);
      continue;
    }
    const top = text.split(/\njobs:/)[0];
    if (/concurrency:/.test(top)) {
      // Feedback #305: pull request runs may cancel that pull request's older
      // run, but only when the event is a pull_request event, so main never cancels.
      const cancel = loadYaml(text).concurrency["cancel-in-progress"].split(/\s+/).join(" ").trim();
      assert.equal(cancel, "$" + "{{ github.event_name == 'pull_request' && ( github.event.action == 'opened' || github.event.action == 'synchronize' || github.event.action == 'reopened' || ( github.event.action == 'ready_for_review' ) ) }}", name);
      assert.match(top, /format\('lobby-run-\{0\}', github\.run_id\)/, name + " main and manual runs use one group per run");
      assert.doesNotMatch(top, /cancel-in-progress: true/, name + " must not cancel superseded runs on main");
      assert.doesNotMatch(top, /^\s*queue:/m, name + " must not combine queue with cancel-in-progress");
    }
  }
  assert.match(workflow, /\n  push:\n    branches: \[main, backend-test-isolation\]\n/);
  assert.match(workflow, /\n  workflow_dispatch:\n/);
});

test("plan outputs list only the Lobby startup checks a pull request needs", () => {
  const docs = planOutputs(affectedChecks({ event: "pull_request", files: ["docs/ci.md"] }));
  assert.deepEqual(JSON.parse(docs.matrix), { include: [] });
  assert.equal(docs.has_suites, "false");
  assert.equal(docs.browser, "false");

  const strike = planOutputs(affectedChecks({ event: "pull_request", files: ["client/src/bowling/StrikeZone.tsx"] }));
  const names = JSON.parse(strike.matrix).include.map(entry => entry.check);
  assert.ok(names.includes("Strike Zone UI"));
  assert.ok(names.length < LOBBY_MATRIX.length);
  assert.equal(strike.has_suites, "true");
  for (const entry of JSON.parse(strike.matrix).include) assert.ok(LOBBY_MATRIX.some(known => JSON.stringify(known) === JSON.stringify(entry)));
});

test("pushes to main and manual runs plan the full browser suite", () => {
  for (const event of ["push", "workflow_dispatch"]) {
    const outputs = planOutputs(affectedChecks({ event, files: ["docs/ci.md"] }));
    assert.deepEqual(JSON.parse(outputs.matrix).include, LOBBY_MATRIX);
    assert.equal(outputs.has_suites, "true");
    assert.equal(outputs.browser, "true");
  }
  assert.deepEqual(JSON.parse(fullPlan().matrix).include, LOBBY_MATRIX);
  assert.deepEqual(new Set(LOBBY_MATRIX.map(entry => entry.suite)), new Set(BROWSER_CHECKS.filter(check => check !== "browser" && check !== "two-players")));
});

test("the plan command writes GitHub outputs and fails open to the full suite", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-plan-files-"));
  const list = join(dir, "files.txt");
  const { writeFileSync } = requireFs();
  writeFileSync(list, "docs/ci.md\n");
  const scoped = plan(["--event", "pull_request", "--files-from", list]);
  assert.equal(scoped.status, 0);
  assert.equal(scoped.outputs.has_suites, "false");
  assert.deepEqual(JSON.parse(scoped.outputs.matrix), { include: [] });

  const main = plan(["--event", "push"]);
  assert.equal(main.outputs.has_suites, "true");
  assert.equal(JSON.parse(main.outputs.matrix).include.length, LOBBY_MATRIX.length);

  const broken = plan(["--event", "pull_request", "--files-from", join(dir, "missing.txt")]);
  assert.equal(broken.status, 0);
  assert.equal(broken.outputs.has_suites, "true");
  assert.equal(broken.outputs.browser, "true");
  assert.equal(JSON.parse(broken.outputs.matrix).include.length, LOBBY_MATRIX.length);
});

import * as fsModule from "node:fs";
function requireFs() {
  return fsModule;
}

test("browser jobs consume a successful same-revision artifact without rebuilding", () => {
  const security = job("security-prepare"), manual = browserJob("browser-build"), lobby = browserJob("lobby");
  assert.match(security, /npm run build/);
  assert.match(job("security-backend"), /PYTEST_ADDOPTS: --junitxml=/);
  assert.match(job("security"), /tools\/verify-cache-header-results\.py/);
  for (const producer of [security, manual]) {
    assert.match(producer, /ci-web-artifact\.sh pack/);
    assert.match(producer, /actions\/upload-artifact@v4/);
    assert.ok(producer.includes("arena-web-"));
  }
  assert.ok(security.includes("arena-web-${{ github.sha }}-${{ github.run_attempt }}"));
  assert.ok(manual.includes("arena-web-${{ needs.resolve-ref.outputs.sha }}-${{ github.run_attempt }}"));
  assert.match(manual, /needs.plan.outputs.has_suites == 'true'/);
  assert.match(lobby, /needs.browser-build.result == 'success'/);
  assert.match(lobby, /actions\/download-artifact@v4/);
  assert.match(lobby, /ci-web-artifact\.sh unpack/);
  assert.match(lobby, /ci-browser-suites\.mjs --check/);
  assert.doesNotMatch(lobby, /npm ci|build-web|build:models|npm run build/);
});

test("each mandatory check has a fail-fast watcher that cancels only this run", () => {
  for (const gate of MANDATORY) {
    const watcher = job("gate-fail-fast-" + gate);
    assert.match(watcher, new RegExp("^    needs: " + gate + "$", "m"), gate);
    if (gate === "enforce-rules") {
      // A missing human maintainer approval fails enforce-rules without cancelling the other checks.
      assert.match(watcher, /^    if: failure\(\) && needs\.enforce-rules\.outputs\.approval_pending != 'true'$/m, gate);
    } else {
      assert.match(watcher, /^    if: failure\(\)$/m, gate);
    }
    assert.match(watcher, /actions: write/);
    assert.match(watcher, /actions\/runs\/\$\{GITHUB_RUN_ID\}\/cancel/);
    assert.doesNotMatch(watcher, /actions\/runs\?(?!\/\$\{GITHUB_RUN_ID\})/, "must not target other runs");
  }
  assert.match(browserJob("lobby"), /Wait for the shared browser build/);
});
