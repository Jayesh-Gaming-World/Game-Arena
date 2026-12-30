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
  const contains = (values, item) => Array.isArray(values) && values.includes(item);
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
  return new Function("github", "format", "contains", "needs", "cancelled", "failure", "return (" + body + ");")(github, format, contains, needs, () => false, () => false);
}

const prEvent = (number, action, labels = [], draft = true) => ({
  event_name: "pull_request", run_id: 500, workflow: "Lobby startup",
  event: {
    action,
    ...(action === "labeled" || action === "unlabeled" ? { label: { name: "ci:admitted" } } : {}),
    pull_request: { number, draft, labels: labels.map((name) => ({ name })) },
  },
});

test("only Lobby startup runs on pull requests; multiplayer and preview are called workflows", () => {
  const files = readdirSync(new URL(".github/workflows/", root)).filter((f) => /\.ya?ml$/.test(f)).sort();
  const expectedFiles = ["browser-tests.yml", "enforce-rules-review.yml", "isolated-preview.yml", "lobby-smoke.yml", "maintainer-approval-label.yml", "multiplayer-browser.yml", "pr-owner-labels.yml", "test-catalog-post-merge.yml"];
  // The conflict-draft workflow is proposed separately; include it once installed.
  if (files.includes("conflict-draft.yml")) expectedFiles.push("conflict-draft.yml");
  assert.deepEqual(files, expectedFiles.sort());
  assert.deepEqual(Object.keys(on(multi)), ["workflow_call"]);
  assert.deepEqual(Object.keys(on(preview)), ["workflow_call"]);
  // Feedback #371: browser suites run only in browser-tests.yml.
  for (const name of ["lobby", "browser", "multiplayer", "preview", "manual-browser-build"]) {
    assert.equal(lobby.jobs[name], undefined, name + " no longer runs in Lobby startup");
  }
  assert.doesNotMatch(lobbyText, /uses: \.\/\.github\/workflows\//);
  assert.equal(browsers.jobs.multiplayer.uses, "./.github/workflows/multiplayer-browser.yml");
  assert.equal(browsers.jobs.preview.uses, "./.github/workflows/isolated-preview.yml");
  assert.ok(!existsSync(new URL(".github/workflows/priority-lane.yml", root)));
});

test("labeled and unlabeled start Lobby startup so admission changes start a run", () => {
  const types = on(lobby).pull_request.types;
  // Feedback #315: marking a pull request ready only asks for review; it starts no tests.
  assert.deepEqual(types, ["opened", "edited", "synchronize", "reopened", "labeled", "unlabeled"]);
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

test("ready and non-admission label events neither start jobs nor cancel running CI (#315)", () => {
  const selected = (github) => Object.entries(lobby.jobs)
    .filter(([, job]) => Boolean(evaluate(job.if, github)))
    .map(([name]) => name);
  const fullInitial = ["plan", "ci-admission", "enforce-rules", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog"];
  for (const action of ["opened", "synchronize", "reopened", "labeled", "unlabeled"]) {
    for (const admitted of [false, true]) {
      const labels = action === "labeled" || (admitted && action !== "unlabeled") ? ["ci:admitted"] : [];
      const e = prEvent(321, action, labels, false);
      assert.equal(evaluate(lobby.concurrency.group, e), "lobby-pr-321", action);
      assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], e), true, action);
      const jobs = selected(e);
      for (const name of fullInitial) assert.ok(jobs.includes(name), action + " runs " + name);
    }
  }
  for (const admitted of [false, true]) {
    const labels = admitted ? ["ci:admitted", "actor:chatgpt"] : ["actor:chatgpt"];
    const edited = prEvent(321, "edited", labels);
    // Simulate the edited run: every initial job other than enforce-rules is skipped.
    const done = {};
    for (const [name, job] of Object.entries(lobby.jobs)) {
      done[name] = Boolean(evaluate(job.if, edited, Object.keys(done).filter((n) => !done[n])));
    }
    assert.deepEqual(Object.keys(done).filter((n) => done[n]), ["enforce-rules"]);
    assert.equal(evaluate(lobby.concurrency.group, edited), "lobby-run-500");
    assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], edited), false);
    for (const action of ["labeled", "unlabeled"]) {
      for (const label of ["actor:chatgpt", "bug", "ci:admitted-other"]) {
        const e = prEvent(321, action, labels);
        e.event.label = { name: label };
        // Every dependency reports success here, so only each job's own
        // condition can prevent an ignored label event from running.
        assert.deepEqual(selected(e), [], action + " " + label);
        assert.equal(evaluate(lobby.concurrency.group, e), "lobby-run-500");
        assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], e), false);
        const second = { ...e, run_id: 501 };
        assert.notEqual(evaluate(lobby.concurrency.group, second), evaluate(lobby.concurrency.group, e));
      }
    }
  }
  const main = { event_name: "push", ref: "refs/heads/main", run_id: 600, repository: "Jayesh-Gaming-World/Game-Arena", event: {} };
  assert.deepEqual(selected(main), ["plan", "ci-admission", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog", "production-alias"]);
  const manual = { ...main, event_name: "workflow_dispatch" };
  assert.deepEqual(selected(manual), ["plan", "ci-admission", "security-prepare", "security-backend", "security-node", "security", "game-performance", "watchdog"]);
  for (const e of [main, manual]) {
    assert.equal(evaluate(lobby.concurrency.group, e), "lobby-run-600");
    assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], e), false);
  }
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

// Run the actual gate script against a local fake of the GitHub pulls API.
async function runAdmission(responses, { event = "pull_request", token = "test-token" } = {}) {
  const gate = lobby.jobs["ci-admission"];
  const step = gate.steps.find((x) => x.id === "admission");
  const dir = mkdtempSync(join(tmpdir(), "ci-admission-"));
  const output = join(dir, "output"), summary = join(dir, "summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  // Do not make unit tests wait for retry backoff.
  writeFileSync(join(dir, "sitecustomize.py"), "import time\ntime.sleep = lambda seconds: None\n");
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    const next = responses[Math.min(requests.length - 1, responses.length - 1)];
    if (next === "disconnect") { req.socket.destroy(); return; }
    const status = typeof next?.status === "number" ? next.status : 200;
    res.writeHead(status, { "content-type": "application/json", ...(next?.headers ?? {}) });
    if (next?.raw !== undefined) res.end(next.raw);
    else if (status !== 200) res.end(JSON.stringify({ message: "error" }));
    else res.end(JSON.stringify(next));
  });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const env = {
      PATH: process.env.PATH, PYTHONPATH: dir,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
      GITHUB_API_URL: "http://127.0.0.1:" + server.address().port,
      GITHUB_REPOSITORY: "Jayesh-Gaming-World/Game-Arena",
      EVENT_NAME: event, PR_NUMBER: "326", GH_TOKEN: token,
    };
    const result = await new Promise((resolve, reject) => {
      const child = spawn("bash", ["-c", step.run], { env });
      let stdout = "", stderr = "";
      child.stdout.on("data", (d) => stdout += d);
      child.stderr.on("data", (d) => stderr += d);
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    return { ...result, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8"), requests };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}
const livePR = (labels) => ({ number: 326, labels: labels.map((name) => ({ name })) });

test("admission gate is green with admitted yes/no from the live pull request labels", async () => {
  const gate = lobby.jobs["ci-admission"];
  assert.equal(gate.name, "ci-admission");
  assert.equal(gate.outputs.admitted, "$" + "{{ steps.admission.outputs.admitted }}");
  assert.equal(gate["continue-on-error"], undefined);
  const step = gate.steps[0];
  assert.equal(step.env.GH_TOKEN, "$" + "{{ github.token }}");
  assert.equal(step.env.PR_NUMBER, "$" + "{{ github.event.pull_request.number }}");
  assert.doesNotMatch(JSON.stringify(gate), /pull_request\.labels/);

  for (const [labels, admitted] of [[[], false], [["actor:chatgpt", "ci:admitted-other"], false], [["ci:admitted"], true]]) {
    const r = await runAdmission([livePR(labels)]);
    const summary = admitted ? "Admitted: yes — heavy CI will run" : "Admitted: no — heavy CI will skip";
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.output, "admitted=" + admitted + "\n");
    assert.equal(r.summary, summary + "\n");
    assert.doesNotMatch(r.stdout, /::error/);
    assert.deepEqual(r.requests, [{ method: "GET", url: "/repos/Jayesh-Gaming-World/Game-Arena/pulls/326", authorization: "Bearer test-token" }]);
    const marker = gate.steps.find((x) => x.name === summary);
    assert.ok(marker, "the jobs API exposes the decision through the step name");
    assert.equal(marker.if, "steps.admission.outputs.admitted == '" + admitted + "'");
  }
  for (const event of ["push", "workflow_dispatch"]) {
    const r = await runAdmission([], { event, token: "" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.output, "admitted=true\n");
    assert.equal(r.summary, "Admitted: yes — heavy CI will run\n");
    assert.equal(r.requests.length, 0);
  }
});

test("admission gate retries API errors and fails loudly without admitting when lookups keep failing", async () => {
  const recovered = await runAdmission([{ status: 503 }, livePR(["ci:admitted"])]);
  assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  assert.equal(recovered.output, "admitted=true\n");
  assert.equal(recovered.requests.length, 2);

  for (const failure of [
    { status: 500 }, { status: 429 }, { status: 404 }, "disconnect",
    { raw: "not json" }, { number: 326 }, { number: 326, labels: [null] },
    { number: 1, labels: [{ name: "ci:admitted" }] },
  ]) {
    const r = await runAdmission([failure]);
    assert.equal(r.status, 1, JSON.stringify(failure) + " " + r.stdout + r.stderr);
    assert.equal(r.output, "", "a failed lookup must not publish an admission output");
    assert.equal(r.requests.length, 3);
    assert.match(r.stdout, /::error title=CI admission lookup failed::/);
    assert.match(r.summary, /Admitted: unknown — heavy CI will skip/);
  }
  const noToken = await runAdmission([livePR(["ci:admitted"])], { token: "" });
  assert.equal(noToken.status, 1);
  assert.equal(noToken.output, "");
  assert.match(noToken.stdout, /::error/);
});

test("security shards wait for cheap gates for the runner budget; browser suites stay outside admission", () => {
  const dependents = Object.entries(lobby.jobs).filter(([name, job]) => name !== "notify-green" && [job.needs ?? []].flat().includes("ci-admission"));
  assert.deepEqual(dependents.map(([name]) => name), ["security-backend", "security-node", "production-alias"]);
  for (const [name, job] of Object.entries(lobby.jobs)) {
    if (name === "production-alias") {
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
    for (const action of ["opened", "synchronize", "reopened"]) {
      assert.equal(Boolean(evaluate(cond, prEvent(321, action, []))), true, name + " on unadmitted " + action);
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
  const initialRoots = Object.entries(lobby.jobs).filter(([, job]) => !job.needs).map(([name]) => name);
  assert.deepEqual(initialRoots, ["plan", "enforce-rules", "security-prepare", "game-performance", "watchdog"]);
  for (const name of ["security-backend", "security-node"]) assert.deepEqual(lobby.jobs[name].needs, ["security-prepare", "ci-admission", "game-performance", "watchdog"]);
  assert.equal(lobby.jobs["security-backend"].strategy["max-parallel"], 2);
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
  const watchers = ["enforce-rules", "security", "game-performance", "watchdog"].map((gate) => "gate-fail-fast-" + gate);
  assert.deepEqual(Object.keys(lobby.jobs).sort(), [...initialRoots, "security-backend", "security-node", "security", "ci-admission", "production-alias", ...watchers, "notify-green"].sort());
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
