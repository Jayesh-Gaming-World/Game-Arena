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
  const success = { success: true, result: "success", outputs: { has_suites: "true", browser: "true" } };
  const skipped = github.event_name === "pull_request" ? ["manual-browser-build"] :
    github.event_name === "push" ? ["enforce-rules", "manual-browser-build"] :
    ["enforce-rules", "security"];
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
  assert.deepEqual(files, ["enforce-rules-guard.yml", "isolated-preview.yml", "lobby-smoke.yml", "multiplayer-browser.yml", "pr-owner-labels.yml"]);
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
  const fullInitial = ["plan", "ci-admission", "enforce-rules", "security", "game-performance", "watchdog"];
  for (const action of ["opened", "synchronize", "reopened", "labeled", "unlabeled"]) {
    for (const admitted of [false, true]) {
      const labels = action === "labeled" || (admitted && action !== "unlabeled") ? ["ci:admitted"] : [];
      const e = prEvent(321, action, labels, false);
      assert.equal(evaluate(lobby.concurrency.group, e), "lobby-pr-321", action);
      assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], e), true, action);
      const jobs = selected(e);
      for (const name of fullInitial) assert.ok(jobs.includes(name), action + " runs " + name);
      for (const name of ["lobby", "browser", "multiplayer", "preview"]) {
        assert.equal(jobs.includes(name), labels.includes("ci:admitted"), action + " " + name);
      }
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
  assert.deepEqual(selected(main), ["plan", "ci-admission", "security", "lobby", "game-performance", "watchdog", "browser", "multiplayer", "preview"]);
  const manual = { ...main, event_name: "workflow_dispatch" };
  assert.ok(selected(manual).includes("plan"));
  assert.ok(selected(manual).includes("manual-browser-build"));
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

test("every heavy job follows the admission output, not the event payload labels", () => {
  const heavy = Object.entries(lobby.jobs).filter(([name, job]) => name !== "notify-green" && [job.needs ?? []].flat().includes("ci-admission"));
  assert.deepEqual(heavy.map(([name]) => name).sort(), ["browser", "lobby", "multiplayer", "preview"]);
  for (const [name, job] of heavy) {
    assert.match(job.if, /needs\.ci-admission\.outputs\.admitted == 'true'/, name);
    assert.match(job.if, /needs\.ci-admission\.result == 'success'/, name);
    assert.match(job.if, /!cancelled\(\)/, name);
    assert.match(job.if, /needs\.plan\.result == 'success'/, name);
    // The label was added after the event snapshot: the live result admits it.
    assert.equal(Boolean(evaluate(job.if, prEvent(326, "synchronize", []), [], { result: "success", output: "true" })), true, name);
    const labeled = prEvent(326, "synchronize", ["ci:admitted"]);
    for (const admission of [
      { result: "success", output: "false" },
      { result: "success" },
      { result: "success", output: "unexpected" },
      { result: "failure" },
      { result: "failure", output: "true" },
      { result: "cancelled", output: "true" },
      { result: "skipped" },
    ]) {
      assert.equal(Boolean(evaluate(job.if, labeled, [], admission)), false, name + " " + JSON.stringify(admission));
    }
    assert.equal(Boolean(evaluate(job.if, labeled, ["plan"])), false, name + " still requires plan");
    for (const event_name of ["push", "workflow_dispatch"]) {
      const e = { event_name, ref: "refs/heads/main", repository: "Jayesh-Gaming-World/Game-Arena", event: {} };
      assert.equal(Boolean(evaluate(job.if, e)), true, name + " on " + event_name);
    }
  }
});

test("heavy CI runs only for admitted pull requests, and always on main and manual runs", () => {
  for (const name of ["lobby", "browser", "multiplayer", "preview"]) {
    const cond = lobby.jobs[name].if;
    assert.equal(Boolean(evaluate(cond, prEvent(1, "synchronize"))), false, name);
    assert.equal(Boolean(evaluate(cond, prEvent(1, "synchronize", ["ci:admitted"]))), true, name);
    for (const event_name of ["push", "workflow_dispatch"]) {
      assert.equal(Boolean(evaluate(cond, { event_name, ref: "refs/heads/main", repository: "Jayesh-Gaming-World/Game-Arena", event: {} })), true, name);
    }
  }
  // Cheap checks are not gated on admission: opened and pushed pull requests
  // run them whether or not they are admitted. Only unrelated label events skip them.
  for (const name of ["plan", "enforce-rules", "security", "game-performance", "watchdog"]) {
    const cond = String(lobby.jobs[name].if ?? "");
    assert.doesNotMatch(cond, /pull_request\.labels/, name);
    for (const action of ["opened", "synchronize", "reopened"]) {
      assert.equal(Boolean(evaluate(cond, prEvent(321, action, []))), true, name + " on unadmitted " + action);
    }
  }
  // Called workflows start alongside the mandatory checks (feedback #317).
  for (const name of ["multiplayer", "preview"]) {
    assert.deepEqual([lobby.jobs[name].needs].flat(), ["plan", "ci-admission"], name + " waits only for plan and ci-admission");
  }
});

const MAX_ADMITTED_PRS = 2;

function budget(event, ref = "refs/heads/main") {
  const github = { ...prEvent(321, "synchronize", ["ci:admitted"]), event_name: event, ref };
  const lobbyParallel = evaluate(lobby.jobs.lobby.strategy["max-parallel"], github);
  const multiParallel = evaluate(multi.jobs["multiplayer-suites"].strategy["max-parallel"], github);
  return { lobbyParallel, multiParallel, lobbyHeavy: lobbyParallel + 1 };
}

test("one pull request uses at most 7 concurrent jobs across the run and its called workflows", async () => {
  const { lobbyParallel, multiParallel, lobbyHeavy } = budget("pull_request", "refs/pull/321/merge");
  assert.equal(lobbyParallel, 4);
  assert.equal(multiParallel, 1);
  assert.deepEqual(multi.jobs["multiplayer-suites"].strategy.matrix.group, ["turbo-live", "layouts", "interactions", "club-duel-final"]);
  const { fullPlan } = await import("./ci-affected-checks.mjs");
  const checks = JSON.parse(fullPlan().matrix).include;
  assert.equal(checks.length, 23);
  assert.deepEqual(checks.filter(job => job.storyView).map(job => job.storyView).sort(),
    ["desktop", "landscape", "phone"]);

  // The initial phase starts plan and the four mandatory checks together.
  const initialRoots = Object.entries(lobby.jobs).filter(([, job]) => !job.needs).map(([name]) => name);
  assert.deepEqual(initialRoots, ["plan", "enforce-rules", "security", "game-performance", "watchdog"]);
  const gate = lobby.jobs["ci-admission"];
  assert.equal(gate.needs, "plan");
  assert.match(gate.if.replace(/\s+/g, " ").trim(), /^!cancelled\(\) && /);
  assert.equal(Boolean(evaluate(gate.if, prEvent(321, "synchronize"))), true);
  assert.equal(Boolean(evaluate(gate.if, prEvent(321, "edited"))), false);
  for (const event_name of ["push", "workflow_dispatch"]) {
    assert.equal(Boolean(evaluate(gate.if, { event_name, event: {} })), true, event_name);
  }
  const heavyJobs = ["lobby", "browser", "multiplayer", "preview"];
  for (const name of heavyJobs) {
    assert.ok(lobby.jobs[name].needs.includes("ci-admission"), name + " must wait for the admission result");
    assert.ok(lobby.jobs[name].needs.includes("plan"), name + " needs plan");
    for (const dep of ["enforce-rules", "security", "game-performance", "watchdog"]) {
      assert.ok(![lobby.jobs[name].needs].flat().includes(dep), name + " must not wait for " + dep);
    }
    assert.match(lobby.jobs[name].if, /!cancelled\(\)/, name + " must still run on main when ci-admission or enforce-rules dependencies are skipped");
  }
  const manual = lobby.jobs["manual-browser-build"];
  assert.deepEqual(manual.needs, ["plan"]);
  assert.match(manual.if, /github.event_name == 'workflow_dispatch'/);

  // Every top-level job belongs to one of the two accounted phases.
  const watchers = ["enforce-rules", "security", "game-performance", "watchdog"].map((gate) => "gate-fail-fast-" + gate);
  assert.deepEqual(Object.keys(lobby.jobs).sort(), [...initialRoots, "ci-admission", "manual-browser-build", ...heavyJobs, ...watchers, "notify-green"].sort());
  assert.deepEqual(Object.keys(multi.jobs), ["multiplayer-plan", "multiplayer-build", "multiplayer-suites", "two-players"]);
  assert.equal(multi.jobs["multiplayer-build"].needs, "multiplayer-plan");
  assert.deepEqual(multi.jobs["multiplayer-suites"].needs, ["multiplayer-plan", "multiplayer-build"]);
  assert.deepEqual(multi.jobs["two-players"].needs, ["multiplayer-plan", "multiplayer-build", "multiplayer-suites"]);

  const previewPeak = Object.keys(preview.jobs).length;
  assert.equal(previewPeak, 1);
  const heavyPhase = lobbyHeavy + multiParallel + previewPeak;
  assert.equal(heavyPhase, 7);
  assert.ok(Math.max(initialRoots.length, heavyPhase) <= 7);
  assert.equal(MAX_ADMITTED_PRS * heavyPhase, 14);
  const docs = read("docs/ci.md");
  assert.match(docs, /\| \*\*Total\*\* \| \| \*\*7\*\* \| \*\*8\*\* \|/);
  assert.match(docs, /keeps at most 2 open pull requests labeled `ci:admitted`/);
});

test("main and manual runs use at most 8 concurrent jobs without cancelling main", () => {
  for (const [event, ref] of [["push", "refs/heads/main"], ["push", "refs/heads/backend-test-isolation"], ["workflow_dispatch", "refs/heads/main"]]) {
    const { lobbyParallel, multiParallel, lobbyHeavy } = budget(event, ref);
    assert.equal(lobbyParallel, 4);
    assert.equal(multiParallel, 2);
    assert.equal(lobbyHeavy + multiParallel + Object.keys(preview.jobs).length, 8);
    assert.equal(evaluate(lobby.concurrency["cancel-in-progress"], { event_name: event, ref }), false);
  }
  assert.equal(lobby.jobs.lobby.strategy["fail-fast"], false);
  assert.equal(multi.jobs["multiplayer-suites"].strategy["fail-fast"], false);
});
