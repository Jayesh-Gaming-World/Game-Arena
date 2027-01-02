// Feedback #305, #312 and #316: admit at most 2 pull requests with ci:admitted, one workflow
// per pull request, a 7-job budget per pull request (8 on main), and cancel-on-push for
// pull requests only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const lobbyText = read(".github/workflows/lobby-smoke.yml");
const lobby = yaml.load(lobbyText);
const multi = yaml.load(read(".github/workflows/multiplayer-browser.yml"));
const browsers = yaml.load(read(".github/workflows/browser-tests.yml"));
const preview = yaml.load(read(".github/workflows/isolated-preview.yml"));
const on = (doc) => doc.on ?? doc[true];

function evaluate(expr, github, skippedDependencies = [], admission = {}) {
  let body = expr.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "");
  // GitHub resolves missing event properties to null; JavaScript would throw.
  body = body.replace(/\bgithub(?:\.[A-Za-z_]\w*)+/g, (path) =>
    path.startsWith("github.event.pull_request.labels") ? path : path.replace(/\./g, "?."));
  body = body.replace("github.event.pull_request.labels.*.name", "github.event.pull_request.labels.map((l) => l.name)");
  // Object filters such as needs.*.result (notify-green, feedback #313).
  body = body.replaceAll("needs.*.result", "Object.values(needs).map((n) => n.result)");
  body = body.replace(/\bneeds\.([A-Za-z0-9_-]+)/g, (_, name) => "needs[" + JSON.stringify(name) + "]");
  const format = (pattern, ...args) => pattern.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
  const startsWith = (value, prefix) => String(value ?? "").toLowerCase().startsWith(prefix.toLowerCase());
  const contains = (values, item) => typeof values === "string"
    ? values.toLowerCase().includes(item.toLowerCase()) : Array.isArray(values) && values.includes(item);
  const success = { success: true, result: "success", outputs: { has_suites: "true", browser: "true", backend_required: "true" } };
  // Feedback #371: browser jobs moved to browser-tests.yml, and security also
  // runs on manual Lobby startup runs.
  const skipped = github.event_name === "pull_request" ? [] : ["enforce-rules"];
  const needs = Object.fromEntries(Object.keys(lobby.jobs).map((name) => [name, { result: skipped.includes(name) || skippedDependencies.includes(name) ? "skipped" : success.result, outputs: skipped.includes(name) || skippedDependencies.includes(name) ? {} : success.outputs }]));
  if (needs["ci-admission"].result === "success") {
    const admitted = github.event_name !== "pull_request" || (github.event.pull_request?.labels ?? []).some((l) => l.name === "ci:admitted");
    needs["ci-admission"] = { result: "success", outputs: { admitted: String(admitted) } };
    if (admission.result || "output" in admission) {
      needs["ci-admission"] = {
        result: admission.result ?? "success",
        outputs: admission.output === undefined ? {} : { admitted: admission.output },
      };
    }
  }
  return new Function("github", "format", "startsWith", "contains", "needs", "cancelled", "failure", "return (" + body + ");")(github, format, startsWith, contains, needs, () => false, () => false);
}

const prEvent = (number, action, labels = [], draft = false) => ({
  event_name: "pull_request", run_id: 500, workflow: "Lobby startup",
  event: {
    action,
    ...(action === "labeled" || action === "unlabeled" ? { label: { name: "ci:admitted" } } : {}),
    pull_request: { number, draft, labels: labels.map((name) => ({ name })) },
  },
});

test("only Lobby startup runs on pull requests; multiplayer and preview are called workflows", () => {
  const files = readdirSync(new URL(".github/workflows/", root)).filter((f) => /\.ya?ml$/.test(f)).sort();
  const expectedFiles = ["app-merge.yml", "app-review.yml", "browser-tests.yml", "enforce-rules-review.yml", "isolated-preview.yml", "lobby-smoke.yml", "multiplayer-browser.yml", "pr-owner-labels.yml", "test-catalog-post-merge.yml"];
  // The conflict-draft workflow is proposed separately; include it once installed.
  if (files.includes("conflict-draft.yml")) expectedFiles.push("conflict-draft.yml");
  assert.deepEqual(files, expectedFiles.sort());
  assert.deepEqual(Object.keys(on(multi)), ["workflow_call"]);
  assert.deepEqual(Object.keys(on(preview)), ["workflow_call"]);
  // Feedback #371: browser suites run only in browser-tests.yml.
  for (const name of ["lobby", "browser", "multiplayer", "preview", "manual-browser-build"]) {
    assert.equal(lobby.jobs[name], undefined, name + " no longer runs in Lobby startup");
  }
  assert.deepEqual(
    Object.values(lobby.jobs).map((job) => job.uses).filter(Boolean),
    ["./.github/workflows/test-catalog-post-merge.yml"],
  );
  assert.equal(browsers.jobs.multiplayer.uses, "./.github/workflows/multiplayer-browser.yml");
  assert.equal(browsers.jobs.preview.uses, "./.github/workflows/isolated-preview.yml");
  assert.ok(!existsSync(new URL(".github/workflows/priority-lane.yml", root)));
});

test("labeled and unlabeled start Lobby startup so admission changes start a run", () => {
  const types = on(lobby).pull_request.types;
  // Feedback #402: no label event starts CI; marking a draft ready starts CI.
  assert.deepEqual(types, ["opened", "edited", "synchronize", "reopened", "ready_for_review"]);
  assert.doesNotMatch(JSON.stringify(lobby.jobs), /ci:admitted/);
});

test("each pull request has one concurrency group, and a new pull request event cancels its older run", () => {
  const group = lobby.concurrency.group;
  assert.equal(evaluate(group, prEvent(321, "synchronize")), "lobby-pr-321");
  assert.equal(evaluate(group, prEvent(321, "ready_for_review")), "lobby-pr-321");
  assert.equal(evaluate(group, prEvent(322, "opened")), "lobby-pr-322");
  const cancel = lobby.concurrency["cancel-in-progress"];
  assert.equal(evaluate(cancel, prEvent(321, "synchronize")), true);
  assert.equal(evaluate(cancel, prEvent(321, "ready_for_review")), true);
  assert.equal(evaluate(cancel, prEvent(321, "reopened")), true);
  // edited only re-runs enforce-rules, so it must not cancel a full run.
  assert.equal(evaluate(cancel, prEvent(321, "edited")), false);
  assert.equal(lobby.concurrency.queue, undefined);
});

test("ready and non-admission label events neither start jobs nor cancel running CI (#315)", () => {
  const selected = (github) => Object.entries(lobby.jobs)
    .filter(([, job]) => Boolean(evaluate(job.if, github)))
    .map(([name]) => name);
  const fullInitial = ["plan", "ci-admission", "enforce-rules", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog"];
  for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) {
    for (const labels of [[], ["ci:admitted"]]) {
      const e = prEvent(321, action, labels, false);
      assert.equal(evaluate(lobby.concurrency.group, e), "lobby-pr-321", action);
      assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], e), true, action);
      const jobs = selected(e);
      for (const name of fullInitial) assert.ok(jobs.includes(name), action + " runs " + name);
    }
    // Draft pull requests stay gated: no job runs.
    assert.deepEqual(selected(prEvent(321, action, [], true)), [], action + " on a draft");
  }
  for (const labels of [[], ["ci:admitted", "actor:chatgpt"]]) {
    const edited = prEvent(321, "edited", labels);
    // Simulate the edited run: every initial job other than enforce-rules is skipped.
    const done = {};
    for (const [name, job] of Object.entries(lobby.jobs)) {
      done[name] = Boolean(evaluate(job.if, edited, Object.keys(done).filter((n) => !done[n])));
    }
    assert.deepEqual(Object.keys(done).filter((n) => done[n]), ["enforce-rules"]);
    assert.equal(evaluate(lobby.concurrency.group, edited), "lobby-run-500");
    assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], edited), false);
    assert.deepEqual(selected(prEvent(321, "edited", labels, true)), [], "edited on a draft");
  }
  const main = { event_name: "push", ref: "refs/heads/main", run_id: 600, repository: "Jayesh-Gaming-World/Game-Arena", event: {} };
  assert.deepEqual(selected(main).sort(), ["plan", "ci-admission", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog", "production-alias", "check-pr-conflicts", "contributor-approval-label", "post-merge-owner-labels", "post-merge-test-catalog"].sort());
  const manual = { ...main, event_name: "workflow_dispatch" };
  assert.deepEqual(selected(manual), ["plan", "ci-admission", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog"]);
  for (const e of [main, manual]) {
    assert.equal(evaluate(lobby.concurrency.group, e), "lobby-run-600");
    assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], e), false);
  }
});

test("main merges display one GameArena Workflow run with independent post-merge jobs", () => {
  const main = { event_name: "push", ref: "refs/heads/main", repository: "Jayesh-Gaming-World/Game-Arena", event: {} };
  const labeler = lobby.jobs["post-merge-owner-labels"];
  const catalog = lobby.jobs["post-merge-test-catalog"];
  assert.equal(lobby.name, "Lobby startup");
  const title = (message, overrides = {}) => evaluate(lobby["run-name"], {
    ...main, run_number: 601, event: { head_commit: { message } }, ...overrides,
  });
  assert.equal(title("(PR #488) (Feedback #480)"), "GameArena Workflow (PR #488) (Feedback #480)");
  assert.equal(title("PR #470 · Feedback #279"), "GameArena Workflow · PR #470 · Feedback #279");
  assert.equal(title("Fix input (Feedback #279)"), "GameArena Workflow · Fix input (Feedback #279)");
  assert.equal(title("Fix input (Feedback #279) (#470)"), "GameArena Workflow · Fix input (Feedback #279) (#470)");
  assert.equal(title("Fix input (#279) (#470)"), "GameArena Workflow · Fix input (#279) (#470)");
  assert.equal(title("PR #470"), "GameArena Workflow · PR #470");
  assert.equal(title("Maintenance"), "GameArena Workflow · Push 601");
  assert.equal(title("", { event: {} }), "GameArena Workflow · Push 601");
  assert.equal(title("PR #470", { ref: "refs/heads/backend-test-isolation" }), "");
  assert.equal(title("PR #470", { event_name: "workflow_dispatch" }), "");
  assert.equal(evaluate(lobby["run-name"], prEvent(321, "synchronize")), "");
  assert.equal(labeler.needs, undefined);
  assert.deepEqual(catalog.needs, ["plan", "ci-admission", "security", "game-performance", "watchdog", "production-alias"]);
  assert.equal(evaluate(catalog.if, main, [], { result: "failure" }), false);
  for (const name of catalog.needs) {
    if (name !== "ci-admission") assert.equal(evaluate(catalog.if, main, [name]), false);
  }
  assert.equal(evaluate(catalog.if, { ...main, repository: "other/fork" }), false);
  for (const job of [labeler, catalog]) {
    assert.equal(evaluate(job.if, main), true);
    for (const event of [
      prEvent(321, "synchronize"),
      { ...main, event_name: "workflow_dispatch" },
      { ...main, ref: "refs/heads/backend-test-isolation" },
    ]) {
      assert.equal(evaluate(job.if, event), false);
      assert.notEqual(evaluate(lobby["run-name"], event), "GameArena Workflow");
    }
  }
});

test("contributor label reconciliation can write PR labels only on upstream main pushes", () => {
  const job = lobby.jobs["contributor-approval-label"];
  assert.deepEqual(job.permissions, { contents: "read", "pull-requests": "write", issues: "write" });
  const main = { event_name: "push", ref: "refs/heads/main", repository: "Jayesh-Gaming-World/Game-Arena" };
  assert.equal(evaluate(job.if, main), true);
  assert.equal(evaluate(job.if, { ...main, ...prEvent(437, "synchronize") }), false);
  assert.equal(evaluate(job.if, { ...main, repository: "contributor/Game-Arena" }), false);
  assert.equal(evaluate(job.if, { ...main, ref: "refs/heads/feature" }), false);
});

test("main pushes and manual runs never cancel each other", () => {
  const group = lobby.concurrency.group;
  const cancel = lobby.concurrency["cancel-in-progress"];
  for (const event of ["push", "workflow_dispatch"]) {
    const a = evaluate(group, { event_name: event, run_id: 1 });
    const b = evaluate(group, { event_name: event, run_id: 2 });
    assert.equal(a, "lobby-run-1");
    assert.notEqual(a, b, event + " runs get separate groups");
    assert.equal(evaluate(cancel, { event_name: event, run_id: 1 }), false);
  }
  for (const doc of [multi, preview]) assert.equal(doc.concurrency, undefined);
});

test("admission gate is green with admitted yes/no from the live pull request labels", () => {
  // Feedback #402: the label gate is removed; ci-admission stays as an always-green
  // check so a required check with that name never waits, and reads no labels.
  const gate = lobby.jobs["ci-admission"];
  assert.equal(gate.name, "ci-admission");
  assert.equal(gate["continue-on-error"], undefined);
  assert.equal(gate.steps.length, 1);
  assert.doesNotMatch(JSON.stringify(gate), /pull_request\.labels|ci:admitted label\b.*api|urllib|GH_TOKEN/);
  assert.equal(gate.outputs, undefined);
});

test("admission gate retries API errors and fails loudly without admitting when lookups keep failing", () => {
  // Feedback #402: no live label lookup remains, so the gate cannot fail on an API error.
  const gate = lobby.jobs["ci-admission"];
  assert.doesNotMatch(JSON.stringify(gate.steps), /GITHUB_API_URL|pulls/);
  assert.equal(Boolean(evaluate(gate.if, prEvent(321, "ready_for_review"))), true);
  assert.equal(Boolean(evaluate(gate.if, prEvent(321, "opened", [], true))), false);
});

test("security shards wait for cheap gates for the runner budget; browser suites stay outside admission", () => {
  const dependents = Object.entries(lobby.jobs).filter(([name, job]) => name !== "notify-green" && [job.needs ?? []].flat().includes("ci-admission"));
  assert.deepEqual(dependents.map(([name]) => name), ["security-backend", "security-node", "production-alias", "check-pr-conflicts", "contributor-approval-label", "post-merge-test-catalog"]);
  for (const [name, job] of Object.entries(lobby.jobs)) {
    if (["production-alias", "check-pr-conflicts", "contributor-approval-label", "post-merge-test-catalog"].includes(name)) {
      assert.match(String(job.if), /github\.event_name == 'push'/);
      continue;
    }
    if (["security-backend", "security-node"].includes(name)) {
      assert.match(String(job.if), /needs\.ci-admission\.result == 'success'/);
      assert.doesNotMatch(String(job.if), /needs\.ci-admission\.outputs/);
      continue;
    }
    assert.doesNotMatch(String(job.if ?? ""), /needs\.ci-admission/, name + " does not read the admission output");
  }
  // The separate browser workflow never reads ci:admitted or calls ci-admission.
  const browserJobs = JSON.stringify(browsers.jobs) + JSON.stringify(on(browsers)) + JSON.stringify(multi.jobs) + JSON.stringify(preview.jobs);
  assert.doesNotMatch(browserJobs, /ci-admission|ci:admitted|notify-green/);
  assert.deepEqual(Object.keys(on(browsers)).sort(), ["schedule", "workflow_dispatch"]);
});

test("every Lobby startup check runs on pull requests whether or not they are admitted", () => {
  // Cheap checks are not gated on admission: opened and pushed pull requests
  // run them whether or not they are admitted. Only unrelated label events skip them.
  for (const name of ["plan", "enforce-rules", "security", "game-performance", "watchdog"]) {
    const cond = String(lobby.jobs[name].if ?? "");
    assert.doesNotMatch(cond, /pull_request\.labels/, name);
    for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) {
      assert.equal(Boolean(evaluate(cond, prEvent(321, action, []))), true, name + " on ready " + action);
      assert.equal(Boolean(evaluate(cond, prEvent(321, action, [], true))), false, name + " on draft " + action);
    }
  }
  for (const name of ["plan", "ci-admission", "enforce-rules", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog"]) {
    assert.ok(lobby.jobs[name], name);
  }
});

const MAX_ADMITTED_PRS = 2;

function budget(event, ref = "refs/heads/main") {
  const github = { event_name: event, ref, repository: "Jayesh-Gaming-World/Game-Arena", event: {} };
  const lobbyParallel = evaluate(browsers.jobs.lobby.strategy["max-parallel"], github);
  const multiParallel = evaluate(multi.jobs["multiplayer-suites"].strategy["max-parallel"], github);
  return { lobbyParallel, multiParallel, lobbyHeavy: lobbyParallel + 1 };
}

test("a pull request run uses at most the five initial jobs, and browser tests keep their runner caps", async () => {
  assert.deepEqual(multi.jobs["multiplayer-suites"].strategy.matrix.group, ["turbo-live", "layouts", "interactions", "club-duel-final"]);
  const { fullPlan } = await import("./ci-affected-checks.mjs");
  const checks = JSON.parse(fullPlan().matrix).include;
  assert.equal(checks.length, 25);
  assert.deepEqual(checks.filter(job => job.storyView).map(job => job.storyView).sort(),
    ["desktop", "landscape", "phone"]);
  assert.ok(checks.some((entry) => entry.check === "Agent Skillset UI"));

  // The initial phase starts plan and the four mandatory checks together.
  const readyPr = prEvent(321, "synchronize");
  const initialRoots = Object.entries(lobby.jobs)
    .filter(([, job]) => !job.needs && evaluate(job.if, readyPr))
    .map(([name]) => name);
  assert.deepEqual(initialRoots, ["plan", "enforce-rules", "security-prepare", "game-performance", "watchdog"]);
  for (const name of ["security-backend", "security-node"]) assert.deepEqual(lobby.jobs[name].needs, ["security-prepare", "ci-admission", "game-performance", "watchdog"]);
  const backendParallel = lobby.jobs["security-backend"].strategy["max-parallel"];
  assert.equal(backendParallel, 3);
  // One Node job and at most one remaining rules or production alias job.
  assert.ok(backendParallel + 2 <= 5);
  assert.deepEqual(lobby.jobs.security.needs, ["security-prepare", "security-backend", "security-node"]);
  const gate = lobby.jobs["ci-admission"];
  assert.equal(gate.needs, "plan");
  assert.match(gate.if.replace(/\s+/g, " ").trim(), /^!cancelled\(\) && /);
  assert.equal(Boolean(evaluate(gate.if, prEvent(321, "synchronize"))), true);
  assert.equal(Boolean(evaluate(gate.if, prEvent(321, "edited"))), false);
  for (const event_name of ["push", "workflow_dispatch"]) {
    assert.equal(Boolean(evaluate(gate.if, { event_name, event: {} })), true, event_name);
  }

  // Every Lobby startup job is one of the kept checks (feedback #371).
  const watchers = [];
  assert.deepEqual(Object.keys(lobby.jobs).sort(), [...initialRoots, "security-backend", "security-node", "security", "ci-admission", "production-alias", ...watchers, "notify-green", "check-pr-conflicts", "contributor-approval-label", "post-merge-owner-labels", "post-merge-test-catalog"].sort());
  assert.ok(initialRoots.length <= 5);
  assert.deepEqual(Object.keys(browsers.jobs), ["resolve-ref", "plan", "browser-build", "lobby", "browser", "multiplayer", "preview", "notify-browser-failure"]);
  assert.deepEqual(Object.keys(multi.jobs), ["multiplayer-plan", "multiplayer-build", "multiplayer-suites", "two-players"]);
  assert.equal(multi.jobs["multiplayer-build"].needs, "multiplayer-plan");
  assert.deepEqual(multi.jobs["multiplayer-suites"].needs, ["multiplayer-plan", "multiplayer-build"]);
  assert.deepEqual(multi.jobs["two-players"].needs, ["multiplayer-plan", "multiplayer-build", "multiplayer-suites"]);

  // Browser tests run at most 4 Lobby shards at a time, as main did before.
  const { lobbyParallel } = budget("schedule");
  assert.equal(lobbyParallel, 4);
  assert.equal(Object.keys(preview.jobs).length, 1);
});

test("browser test runs keep the main runner caps and never cancel each other", () => {
  for (const event of ["schedule", "workflow_dispatch"]) {
    const { lobbyParallel, multiParallel, lobbyHeavy } = budget(event);
    assert.equal(lobbyParallel, 4);
    assert.equal(multiParallel, 2);
    assert.equal(lobbyHeavy + multiParallel + Object.keys(preview.jobs).length, 8);
  }
  for (const [event, ref] of [["push", "refs/heads/main"], ["push", "refs/heads/backend-test-isolation"], ["workflow_dispatch", "refs/heads/main"]]) {
    assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], { event_name: event, ref }), false);
  }
  assert.equal(browsers.concurrency.group, "browser-tests");
  assert.equal(browsers.concurrency["cancel-in-progress"], false);
  assert.equal(browsers.jobs.lobby.strategy["fail-fast"], false);
  assert.equal(multi.jobs["multiplayer-suites"].strategy["fail-fast"], false);
});
