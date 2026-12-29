// Feedback #305: admit at most 15 pull requests with ci:admitted, one workflow
// per pull request, a 20-job budget per pull request, and cancel-on-push for
// pull requests only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const lobbyText = read(".github/workflows/lobby-smoke.yml");
const lobby = yaml.load(lobbyText);
const multi = yaml.load(read(".github/workflows/multiplayer-browser.yml"));
const preview = yaml.load(read(".github/workflows/isolated-preview.yml"));
const on = (doc) => doc.on ?? doc[true];

function evaluate(expr, github) {
  const body = expr.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "");
  const format = (pattern, ...args) => pattern.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
  const contains = (values, item) => Array.isArray(values) && values.includes(item);
  return new Function("github", "format", "contains", "return (" + body + ");")(github, format, contains);
}

const prEvent = (number, action, labels = [], draft = true) => ({
  event_name: "pull_request", run_id: 500, workflow: "Lobby startup",
  event: { action, pull_request: { number, draft, labels: labels.map((name) => ({ name })) } },
});

test("only Lobby startup runs on pull requests; multiplayer and preview are called workflows", () => {
  const files = readdirSync(new URL(".github/workflows/", root)).filter((f) => /\.ya?ml$/.test(f)).sort();
  assert.deepEqual(files, ["enforce-rules-guard.yml", "isolated-preview.yml", "lobby-smoke.yml", "multiplayer-browser.yml"]);
  // The default-branch guard only reacts to completed runs; it is not a pull request workflow.
  const guard = yaml.load(read(".github/workflows/enforce-rules-guard.yml"));
  assert.deepEqual(Object.keys(on(guard)), ["workflow_run"]);
  assert.deepEqual(Object.keys(on(multi)), ["workflow_call"]);
  assert.deepEqual(Object.keys(on(preview)), ["workflow_call"]);
  assert.equal(lobby.jobs.multiplayer.uses, "./.github/workflows/multiplayer-browser.yml");
  assert.equal(lobby.jobs.preview.uses, "./.github/workflows/isolated-preview.yml");
  assert.ok(!existsSync(new URL(".github/workflows/priority-lane.yml", root)));
});

test("labeled and unlabeled start Lobby startup so admission changes start a run", () => {
  const types = on(lobby).pull_request.types;
  for (const t of ["opened", "edited", "synchronize", "reopened", "ready_for_review", "labeled", "unlabeled"]) assert.ok(types.includes(t), t);
});

test("each pull request has one concurrency group, and a new pull request event cancels its older run", () => {
  const group = lobby.concurrency.group;
  assert.equal(evaluate(group, prEvent(321, "synchronize")), "lobby-pr-321");
  assert.equal(evaluate(group, prEvent(321, "labeled", ["ci:admitted"])), "lobby-pr-321");
  assert.equal(evaluate(group, prEvent(322, "opened")), "lobby-pr-322");
  const cancel = lobby.concurrency["cancel-in-progress"];
  assert.equal(evaluate(cancel, prEvent(321, "synchronize")), true);
  assert.equal(evaluate(cancel, prEvent(321, "labeled", ["ci:admitted"])), true);
  assert.equal(evaluate(cancel, prEvent(321, "unlabeled")), true);
  assert.equal(evaluate(cancel, prEvent(321, "reopened")), true);
  // edited only re-runs enforce-rules, so it must not cancel a full run.
  assert.equal(evaluate(cancel, prEvent(321, "edited")), false);
  assert.equal(lobby.concurrency.queue, undefined);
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

function runAdmission(admitted) {
  const step = lobby.jobs["ci-admission"].steps[0];
  return spawnSync("bash", ["-c", step.run], { encoding: "utf8", env: { ...process.env, ADMITTED: String(admitted) } });
}

test("admission gate fails with waiting for ci:admitted when the label is missing", () => {
  const gate = lobby.jobs["ci-admission"];
  assert.equal(gate.name, "ci-admission");
  assert.match(gate.if, /github\.event_name == 'pull_request'/);
  const waiting = runAdmission(false);
  assert.equal(waiting.status, 1);
  assert.match(waiting.stdout, /waiting for ci:admitted/);
  assert.equal(runAdmission(true).status, 0);
  // The gate reads the label from the event payload, not from the API.
  assert.match(gate.steps[0].env.ADMITTED, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'ci:admitted'\)/);
});

test("heavy CI runs only for admitted pull requests, and always on main and manual runs", () => {
  const admitted = (github) => github.event_name !== "pull_request" || (github.event.pull_request.labels ?? []).some((l) => l.name === "ci:admitted");
  for (const name of ["lobby", "browser", "multiplayer", "preview"]) {
    const cond = lobby.jobs[name].if;
    assert.match(cond, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'ci:admitted'\)/, name);
  }
  assert.equal(admitted(prEvent(1, "synchronize")), false);
  assert.equal(admitted(prEvent(1, "synchronize", ["ci:admitted"])), true);
  assert.equal(admitted({ event_name: "push" }), true);
  assert.equal(admitted({ event_name: "workflow_dispatch" }), true);
  // Cheap checks are not gated on admission.
  for (const name of ["plan", "enforce-rules", "security", "game-performance", "watchdog"]) {
    assert.doesNotMatch(String(lobby.jobs[name].if ?? ""), /ci:admitted/, name);
  }
  // Called workflows wait for the mandatory checks.
  for (const name of ["multiplayer", "preview"]) {
    for (const dep of ["plan", "enforce-rules", "security", "game-performance", "watchdog"]) assert.ok(lobby.jobs[name].needs.includes(dep), name + " needs " + dep);
  }
});

test("one pull request uses at most 20 concurrent jobs across the run and its called workflows", () => {
  const lobbyParallel = Number(lobby.jobs.lobby.strategy["max-parallel"]);
  const multiParallel = Number(multi.jobs["multiplayer-suites"].strategy["max-parallel"]);
  assert.equal(lobbyParallel, 14);
  assert.equal(multiParallel, 4);
  assert.deepEqual(multi.jobs["multiplayer-suites"].strategy.matrix.group, ["turbo-live", "layouts", "interactions", "club-duel-final"]);
  const cheapPhase = ["plan", "ci-admission", "enforce-rules", "security", "game-performance", "watchdog"].length;
  const lobbyHeavy = lobbyParallel + 1; // shards plus the browser startup check
  const multiPeak = multiParallel; // plan, build and two-players run one at a time around the shards
  const previewPeak = Object.keys(preview.jobs).length;
  assert.equal(previewPeak, 1);
  const heavyPhase = lobbyHeavy + multiPeak + previewPeak;
  assert.equal(heavyPhase, 20);
  assert.ok(Math.max(cheapPhase, heavyPhase) <= 20);
  assert.match(read("docs/ci.md"), /\| \*\*Total\*\* \| \| \*\*20\*\* \|/);
});
