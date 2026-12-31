// Feedback #313: failed heavy jobs notify grok-bot immediately on pull requests.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync, existsSync, chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const files = readdirSync(new URL(".github/workflows/", root)).filter((f) => /\.ya?ml$/.test(f));
const workflows = Object.fromEntries(files.map((f) => [f, yaml.load(read(".github/workflows/" + f))]));
const actionPath = "./.github/actions/notify-failure";
const action = yaml.load(read(".github/actions/notify-failure/action.yml"));
const guard = "failure() && github.event_name == 'pull_request'";

const E = (s) => "$" + "{{ " + s + " }}";

// Feedback #371: the browser jobs live in browser-tests.yml.
const heavy = {
  "browser-tests.yml": {
    lobby: E("matrix.check"),
    browser: "browser",
  },
  "multiplayer-browser.yml": {
    "multiplayer-plan": "multiplayer / Multiplayer plan",
    "multiplayer-build": "multiplayer / Multiplayer web build",
    "multiplayer-suites": "multiplayer / Multiplayer / " + E("matrix.group"),
    "two-players": "multiplayer / two-players",
  },
  "isolated-preview.yml": {
    preview: "preview / preview",
  },
};

test("every heavy job ends with a failure-only pull request notification", () => {
  for (const [file, jobs] of Object.entries(heavy)) {
    for (const [id, name] of Object.entries(jobs)) {
      const job = workflows[file].jobs[id];
      assert.ok(job, file + ": " + id);
      const last = job.steps.at(-1);
      assert.equal(last.uses, actionPath, file + ": " + id);
      assert.equal(last.if, guard, file + ": " + id);
      assert.equal(last["continue-on-error"], true, file + ": " + id);
      assert.equal(last.with.secret, E("secrets.GROK_FAILFAST_WEBHOOK_SECRET"));
      assert.equal(last.with["job-name"], name, file + ": " + id);
      const prefix = file === "multiplayer-browser.yml" ? "multiplayer / " : file === "isolated-preview.yml" ? "preview / " : "";
      assert.equal(last.with["job-name"], prefix + (job.name ?? id), "reports the GitHub display name");
      const checkouts = job.steps.slice(0, -1).filter((s) => s.uses?.startsWith("actions/checkout@"));
      assert.ok(checkouts.length > 0, file + ": " + id + " checks out the local action");
      for (const s of checkouts.filter((s) => s.if)) {
        assert.equal(s.if, guard);
        assert.equal(s["continue-on-error"], true);
      }
    }
  }
});

test("cheap checks and every other job neither notify nor receive the webhook secret", () => {
  const lobby = workflows["lobby-smoke.yml"];
  for (const id of ["plan", "ci-admission", "enforce-rules", "security", "game-performance", "watchdog"]) {
    assert.ok(lobby.jobs[id], id);
  }
  for (const [file, doc] of Object.entries(workflows)) {
    assert.ok(!JSON.stringify(doc.env ?? {}).includes("GROK_FAILFAST_WEBHOOK_SECRET"));
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (heavy[file]?.[id]) {
        const count = job.steps.filter((s) => s.uses === actionPath).length;
        assert.equal(count, 1, file + ": " + id);
        continue;
      }
      if (file === "browser-tests.yml" && id === "notify-browser-failure") continue;
      const reusable = file === "browser-tests.yml" && ["multiplayer", "preview"].includes(id);
      if (reusable) continue;
      // The all-green job (Action 2) calls its own webhook with its own secret.
      if (file === "lobby-smoke.yml" && id === "notify-green") {
        assert.ok(!JSON.stringify(job).includes("GROK_FAILFAST_WEBHOOK_SECRET"));
        assert.ok(!JSON.stringify(job).includes("notify-failure"));
        continue;
      }
      const text = JSON.stringify(job);
      assert.ok(!text.includes("notify-failure"), file + ": " + id);
      assert.ok(!text.includes("GROK_FAILFAST_WEBHOOK_SECRET"), file + ": " + id);
      assert.ok(!text.includes("api2.cursor.sh/automations"), file + ": " + id);
    }
  }
});

test("notification conditions exclude success, cancellation, main pushes and manual runs", () => {
  const evaluate = new Function("failure", "github", "return (" + guard + ");");
  assert.equal(evaluate(() => true, { event_name: "pull_request" }), true);
  assert.equal(evaluate(() => false, { event_name: "pull_request" }), false);
  for (const event_name of ["push", "workflow_dispatch"]) {
    assert.equal(evaluate(() => true, { event_name }), false);
  }
  const lobby = workflows["lobby-smoke.yml"];
  // Feedback #371: none of these jobs runs on pull requests any more.
  // Browser tests failures on main are reported by notify-browser-failure.
  const browsers = workflows["browser-tests.yml"];
  for (const id of ["lobby", "browser", "multiplayer", "preview"]) {
    assert.equal(lobby.jobs[id], undefined, id);
    assert.ok(browsers.jobs[id], id);
  }
  const triggers = browsers.on ?? browsers[true];
  assert.deepEqual(Object.keys(triggers).sort(), ["schedule", "workflow_dispatch"]);
});

test("reusable workflows receive only the optional failure webhook secret", () => {
  const lobby = workflows["browser-tests.yml"];
  for (const [caller, file] of [["multiplayer", "multiplayer-browser.yml"], ["preview", "isolated-preview.yml"]]) {
    assert.deepEqual(lobby.jobs[caller].secrets, {
      GROK_FAILFAST_WEBHOOK_SECRET: E("secrets.GROK_FAILFAST_WEBHOOK_SECRET"),
    });
    const doc = workflows[file];
    const on = doc.on ?? doc[true];
    assert.deepEqual(on.workflow_call.secrets, { GROK_FAILFAST_WEBHOOK_SECRET: { required: false } });
  }
});

function runAction(overrides = {}, curlStatus = 0) {
  const tmp = mkdtempSync(join(tmpdir(), "notify-failure-"));
  try {
    const step = action.runs.steps[0];
    const curl = join(tmp, "curl");
    writeFileSync(curl, [
      "#!/usr/bin/env node",
      'require("fs").writeFileSync(process.env.CAPTURE, JSON.stringify(process.argv.slice(2)));',
      'process.exit(Number(process.env.CURL_STATUS));',
      "",
    ].join("\n"));
    chmodSync(curl, 0o755);
    const capture = join(tmp, "capture.json");
    const env = {
      PATH: tmp + ":" + process.env.PATH,
      CAPTURE: capture,
      CURL_STATUS: String(curlStatus),
      SECRET: "test-only-secret",
      JOB_NAME: "Hyper Puck UI",
      EVENT_NAME: "pull_request",
      HEAD_BRANCH: "feature/test",
      HEAD_SHA: "a".repeat(40),
      RUN_ID: "123",
      CHECK_RUN_ID: "456",
      RUN_URL: "https://github.com/o/r/actions/runs/123",
      PR_NUMBER: "42",
      ...overrides,
    };
    const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run], { encoding: "utf8", env });
    const calls = existsSync(capture) ? JSON.parse(readFileSync(capture, "utf8")) : null;
    return { result, calls };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("failure callback builds an escaped workflow_job payload", () => {
  assert.equal(action.runs.using, "composite");
  const actionStep = action.runs.steps[0];
  assert.equal(actionStep.env.HEAD_SHA, E("github.event.pull_request.head.sha"));
  assert.equal(actionStep.env.HEAD_BRANCH, E("github.head_ref"));
  assert.equal(actionStep.env.SECRET, E("inputs.secret"));
  for (const input of Object.values(actionStep.env)) {
    assert.ok(!JSON.stringify(actionStep.run).includes(input), "values are passed through the environment");
  }
  const branch = 'feature/"quoted"\\branch\nnext';
  const { result, calls } = runAction({ HEAD_BRANCH: branch });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(calls);
  for (const flag of ["-fsS", "-X", "POST"]) assert.ok(calls.includes(flag), flag);
  assert.equal(calls[calls.indexOf("-m") + 1], "15");
  assert.equal(calls[calls.indexOf("--retry") + 1], "2");
  assert.ok(calls.includes("https://api2.cursor.sh/automations/webhook/ed7760b3-d44f-5ff0-9e5c-8af3a26d99a9"));
  assert.ok(calls.includes("Authorization: Bearer test-only-secret"));
  assert.ok(calls.includes("Content-Type: application/json"));
  assert.ok(calls.includes("X-GitHub-Event: workflow_job"));
  const payload = JSON.parse(calls[calls.indexOf("-d") + 1]);
  assert.deepEqual(payload, {
    action: "completed",
    source: "actions-callback",
    workflow_job: {
      name: "Hyper Puck UI",
      conclusion: "failure",
      head_branch: branch,
      head_sha: "a".repeat(40),
      run_id: 123,
      html_url: "https://github.com/o/r/actions/runs/123/job/456",
    },
    pull_request: { number: 42 },
  });
  assert.ok(!result.stdout.includes("test-only-secret") && !result.stderr.includes("test-only-secret"));
  const fallback = runAction({ CHECK_RUN_ID: "" });
  assert.equal(JSON.parse(fallback.calls[fallback.calls.indexOf("-d") + 1]).workflow_job.html_url, "https://github.com/o/r/actions/runs/123");
});

test("missing secrets skip silently and callback errors never fail the job", () => {
  const missing = runAction({ SECRET: "" });
  assert.equal(missing.result.status, 0);
  assert.equal(missing.calls, null);
  assert.equal(missing.result.stdout + missing.result.stderr, "");
  for (const event of ["push", "workflow_dispatch"]) {
    const other = runAction({ EVENT_NAME: event });
    assert.equal(other.result.status, 0);
    assert.equal(other.calls, null);
  }
  const failed = runAction({}, 22);
  assert.ok(failed.calls);
  assert.equal(failed.result.status, 0);
  const invalid = runAction({ RUN_ID: "not-a-number" });
  assert.equal(invalid.calls, null);
  assert.equal(invalid.result.status, 0);
});

// Action 2 (feedback #313): one all-green callback after an admitted pull
// request's whole Lobby startup run passes.
const green = workflows["lobby-smoke.yml"].jobs["notify-green"];

test("notify-green waits for the PR CI jobs and runs only for ready pull requests", () => {
  const lobby = workflows["lobby-smoke.yml"];
  assert.ok(green, "notify-green job exists");
  const excluded = new Set(["notify-green", "post-merge-owner-labels", "post-merge-test-catalog"]);
  const others = Object.keys(lobby.jobs).filter((id) => !excluded.has(id));
  assert.deepEqual([...green.needs].sort(), [...others].sort());
  for (const id of ["plan", "ci-admission", "enforce-rules", "security", "game-performance", "watchdog"]) {
    assert.ok(green.needs.includes(id), "needs " + id);
  }
  // Nothing depends on notify-green, so it is always the last job.
  for (const [id, job] of Object.entries(lobby.jobs)) {
    if (id !== "notify-green") assert.ok(![].concat(job.needs ?? []).includes("notify-green"), id);
  }
  const cond = green.if;
  assert.match(cond, /github\.event_name == 'pull_request'/);
  assert.match(cond, /github\.event\.pull_request\.draft == false/);
  assert.doesNotMatch(cond, /ci:admitted/);
  assert.match(cond, /!contains\(needs\.\*\.result, 'failure'\)/);
  assert.match(cond, /!contains\(needs\.\*\.result, 'cancelled'\)/);
  assert.match(cond, /!cancelled\(\)/);
  assert.match(cond, /github\.event\.action != 'edited'/);
  assert.doesNotMatch(cond, /success\(\)/, "skipped needs must not block the callback");
  assert.equal(green["runs-on"], "ubuntu-latest");
  assert.equal(green["timeout-minutes"], 2);
  assert.equal(green["continue-on-error"], true);
  assert.equal(green.steps.length, 1);
  assert.equal(green.steps[0]["continue-on-error"], true);
  assert.equal(green.steps[0].env.SECRET, E("secrets.GROK_READY_WEBHOOK_SECRET"));
  assert.equal(green.steps[0].env.HEAD_SHA, E("github.event.pull_request.head.sha"));
  assert.ok(!JSON.stringify(green).includes("GROK_FAILFAST_WEBHOOK_SECRET"));
});

test("notify-green condition accepts skipped needs and rejects failures, cancellations, main and non-admitted runs", () => {
  const expr = green.if.replace(/needs\.\*\.result/g, "needsResults");
  const evaluate = new Function("cancelled", "needsResults", "github", "contains", "return (" + expr + ");");
  const contains = (list, value) => list.includes(value);
  const pr = (action = "synchronize", draft = false) => ({ event_name: "pull_request", event: { action, pull_request: { draft } } });
  assert.equal(evaluate(() => false, ["success", "success"], pr(), contains), true);
  assert.equal(evaluate(() => false, ["success", "skipped", "skipped"], pr(), contains), true);
  assert.equal(evaluate(() => false, ["success", "skipped", "skipped"], pr("ready_for_review"), contains), true);
  assert.equal(evaluate(() => false, ["success", "failure"], pr(), contains), false);
  assert.equal(evaluate(() => false, ["success", "cancelled"], pr(), contains), false);
  assert.equal(evaluate(() => true, ["success"], pr(), contains), false);
  assert.equal(evaluate(() => false, ["success"], pr("edited"), contains), false);
  assert.equal(evaluate(() => false, ["success"], pr("synchronize", true), contains), false);
  for (const event_name of ["push", "workflow_dispatch"]) {
    assert.equal(evaluate(() => false, ["success"], { event_name, event: {} }, contains), false);
  }
});

function runGreen(overrides = {}, curlStatus = 0) {
  const tmp = mkdtempSync(join(tmpdir(), "notify-green-"));
  try {
    const curl = join(tmp, "curl");
    writeFileSync(curl, [
      "#!/usr/bin/env node",
      'require("fs").writeFileSync(process.env.CAPTURE, JSON.stringify(process.argv.slice(2)));',
      'process.exit(Number(process.env.CURL_STATUS));',
      "",
    ].join("\n"));
    chmodSync(curl, 0o755);
    const capture = join(tmp, "capture.json");
    const env = {
      PATH: tmp + ":" + process.env.PATH,
      CAPTURE: capture,
      CURL_STATUS: String(curlStatus),
      SECRET: "test-only-ready-secret",
      HEAD_BRANCH: "feature/test",
      HEAD_SHA: "b".repeat(40),
      RUN_ID: "789",
      RUN_URL: "https://github.com/o/r/actions/runs/789",
      PR_NUMBER: "42",
      ...overrides,
    };
    const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", green.steps[0].run], { encoding: "utf8", env });
    const calls = existsSync(capture) ? JSON.parse(readFileSync(capture, "utf8")) : null;
    return { result, calls };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("notify-green builds an escaped workflow_run payload for the ready webhook", () => {
  const branch = 'feature/"quoted"\\branch';
  const { result, calls } = runGreen({ HEAD_BRANCH: branch });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(calls);
  for (const flag of ["-fsS", "-X", "POST"]) assert.ok(calls.includes(flag), flag);
  assert.equal(calls[calls.indexOf("-m") + 1], "15");
  assert.equal(calls[calls.indexOf("--retry") + 1], "2");
  assert.ok(calls.includes("https://api2.cursor.sh/automations/webhook/15f06238-e5db-5a1f-87ea-af471ef30f9a"));
  assert.ok(calls.includes("Authorization: Bearer test-only-ready-secret"));
  assert.ok(calls.includes("Content-Type: application/json"));
  assert.ok(calls.includes("X-GitHub-Event: workflow_run"));
  assert.deepEqual(JSON.parse(calls[calls.indexOf("-d") + 1]), {
    action: "completed",
    source: "actions-callback",
    workflow_run: {
      name: "Lobby startup",
      conclusion: "success",
      event: "pull_request",
      head_branch: branch,
      head_sha: "b".repeat(40),
      id: 789,
      html_url: "https://github.com/o/r/actions/runs/789",
    },
    pull_request: { number: 42 },
  });
  assert.ok(!result.stdout.includes("test-only-ready-secret") && !result.stderr.includes("test-only-ready-secret"));
});

test("notify-green skips silently without its secret and never fails the run", () => {
  const missing = runGreen({ SECRET: "" });
  assert.equal(missing.result.status, 0);
  assert.equal(missing.calls, null);
  const failed = runGreen({}, 22);
  assert.ok(failed.calls);
  assert.equal(failed.result.status, 0);
  const invalid = runGreen({ RUN_ID: "not-a-number" });
  assert.equal(invalid.calls, null);
  assert.equal(invalid.result.status, 0);
});
