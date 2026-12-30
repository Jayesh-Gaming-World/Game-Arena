// Feedback #371: production monitoring on main pushes and separate browser-test notifications.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const load = (name) => yaml.load(readFileSync(new URL(".github/workflows/" + name, root), "utf8"));
const lobby = load("lobby-smoke.yml");
const browsers = load("browser-tests.yml");
const mainSha = "a".repeat(40);
const otherSha = "b".repeat(40);

function flatten(value) {
  if (Array.isArray(value)) return value;
  return [value];
}

function condition(expression, github, needs, isCancelled = false) {
  let text = String(expression);
  text = text.replace(/needs\.([\w-]+)/g, (_, name) => "needs[" + JSON.stringify(name) + "]");
  const contains = (haystack, needle) => Array.isArray(haystack) && haystack.includes(needle);
  const wrapper = new Proxy(needs, {
    get(target, key) {
      if (key === "_results") return Object.values(target).map((v) => v.result);
      return target[key] ?? { result: "success", outputs: {} };
    },
  });
  text = text.replace(/needs\.\_results/g, "needs._results").replace(/needs\.\*\.result/g, "needs._results");
  return Boolean(new Function("github", "needs", "cancelled", "contains", "return (" + text + ");")(
    github, wrapper, () => isCancelled, contains,
  ));
}

function sandbox(fn) {
  const tmp = mkdtempSync(join(tmpdir(), "browser-main-"));
  try {
    const mock = (name, body) => {
      const path = join(tmp, name);
      writeFileSync(path, "#!" + process.execPath + "\nconst fs=require('fs');const args=process.argv.slice(2);\n" + body);
      chmodSync(path, 0o755);
    };
    const capture = join(tmp, "capture");
    writeFileSync(capture, "");
    mock("git", "console.log(process.env.TEST_SHA);\n");
    mock("gh", [
      "if (args[1] && args[1].includes('/commits/main')) { console.log(process.env.MAIN_SHA); process.exit(0); }",
      "if (args[1] === '--paginate') { if (process.env.EXISTING) console.log(process.env.EXISTING); process.exit(0); }",
      "if (process.env.FAIL_ISSUE) process.exit(1);",
      "fs.appendFileSync(process.env.CAPTURE, JSON.stringify({tool:'gh',args})+'\\n');",
    ].join("\n"));
    mock("curl", "fs.appendFileSync(process.env.CAPTURE, JSON.stringify({tool:'curl',args})+'\\n');\n");
    const output = join(tmp, "output");
    const run = (step, env = {}) => {
      writeFileSync(output, "");
      const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run], {
        encoding: "utf8",
        env: {
          PATH: tmp + ":" + process.env.PATH,
          CAPTURE: capture,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: "o/r",
          GITHUB_REF: "refs/heads/main",
          GITHUB_SHA: mainSha,
          GITHUB_RUN_ID: "123",
          GITHUB_EVENT_NAME: "schedule",
          TEST_SHA: mainSha,
          MAIN_SHA: mainSha,
          RUN_URL: "https://github.com/o/r/actions/runs/123",
          ...env,
        },
      });
      return { ...result, output: Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2))) };
    };
    const calls = () => readFileSync(capture, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return fn({ run, calls });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("production alias check and guarded rollback run only on pushes to main", () => {
  const job = lobby.jobs["production-alias"];
  assert.deepEqual(flatten(job.needs), ["plan", "ci-admission"]);
  const needs = { plan: { result: "success" }, "ci-admission": { result: "success", outputs: { admitted: "true" } } };
  const github = { event_name: "push", ref: "refs/heads/main", repository: "Jayesh-Gaming-World/Game-Arena" };
  assert.equal(condition(job.if, github, needs), true);
  assert.equal(condition(job.if, { ...github, repository: "vsundramurthy/Game-Arena" }, needs), true);
  for (const change of [
    { event_name: "pull_request" },
    { event_name: "workflow_dispatch" },
    { ref: "refs/heads/backend-test-isolation" },
    { repository: "other/repo" },
  ]) assert.equal(condition(job.if, { ...github, ...change }, needs), false, JSON.stringify(change));
  assert.equal(condition(job.if, github, { ...needs, plan: { result: "failure" } }), false);
  // Feedback #402: admission is removed; production-alias no longer reads an admission output.
  assert.doesNotMatch(String(job.if), /admitted/);
  assert.equal(condition(job.if, github, { ...needs, "ci-admission": { result: "failure" } }), false);
  assert.equal(condition(job.if, github, needs, true), false);

  const smoke = job.steps.find((s) => s.id === "smoke");
  assert.equal(smoke.run, 'NODE_PATH="$RUNNER_TEMP/browser/node_modules" node tools/lobby-smoke.mjs "$SITE" "$GITHUB_SHA" --wait-for-production-html');
  const rollback = job.steps.find((s) => s.run?.includes("tools/rollback.mjs"));
  assert.deepEqual(rollback.if.trim().split(/\s*&&\s*/), [
    "failure()", "!cancelled()", "github.event_name == 'push'", "github.ref == 'refs/heads/main'",
    "steps.smoke.outcome == 'failure'", "steps.smoke.outputs.failed_build != ''",
  ]);
  assert.doesNotMatch(JSON.stringify(job.steps), /npm run build|download-artifact/);
  assert.doesNotMatch(JSON.stringify(browsers), /tools\/rollback\.mjs|VERCEL_ROLLBACK_TOKEN/);
  assert.notEqual(browsers.jobs.browser.concurrency.group, job.concurrency.group);
});

test("browser tests normalize main names and commit SHAs for the extra alias check", () => sandbox(({ run }) => {
  const step = browsers.jobs["resolve-ref"].steps.find((s) => s.id === "resolve");
  const cases = [
    [{ REQUESTED_REF: "" }, "true"],
    [{ REQUESTED_REF: "main" }, "true"],
    [{ REQUESTED_REF: "refs/heads/main" }, "true"],
    [{ REQUESTED_REF: mainSha }, "true"],
    [{ REQUESTED_REF: mainSha.slice(0, 7) }, "true"],
    [{ REQUESTED_REF: mainSha, GITHUB_REF: "refs/heads/feature", GITHUB_SHA: otherSha }, "true"],
    [{ REQUESTED_REF: "", GITHUB_REF: "refs/heads/feature" }, "false"],
    [{ REQUESTED_REF: "refs/heads/feature" }, "false"],
    [{ REQUESTED_REF: "refs/tags/main" }, "false"],
    [{ REQUESTED_REF: otherSha, TEST_SHA: otherSha }, "false"],
  ];
  for (const [env, expected] of cases) {
    const result = run(step, env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output.is_main, expected, JSON.stringify(env));
  }
  const smoke = browsers.jobs.browser.steps.find((s) => s.id === "smoke");
  assert.equal(smoke.if, "needs.resolve-ref.outputs.is_main == 'true'");
}));

test("only failed scheduled or dispatched browser runs on main notify CI Agent", () => {
  const job = browsers.jobs["notify-browser-failure"];
  assert.deepEqual([...job.needs].sort(), Object.keys(browsers.jobs).filter((n) => n !== "notify-browser-failure").sort());
  const failed = { "resolve-ref": { result: "success", outputs: { is_main: "true" } }, browser: { result: "failure" } };
  for (const event_name of ["schedule", "workflow_dispatch"]) {
    assert.equal(condition(job.if, { event_name, ref: "refs/heads/main" }, failed), true);
  }
  const github = { event_name: "schedule", ref: "refs/heads/main" };
  assert.equal(condition(job.if, github, failed, true), false);
  assert.equal(condition(job.if, { ...github, ref: "refs/heads/feature" }, failed), false);
  assert.equal(condition(job.if, { ...github, event_name: "push" }, failed), false);
  assert.equal(condition(job.if, github, { "resolve-ref": failed["resolve-ref"], browser: { result: "success" } }), false);
  assert.equal(condition(job.if, github, { ...failed, "resolve-ref": { result: "success", outputs: { is_main: "false" } } }), false);
  assert.equal(condition(job.if, github, { "resolve-ref": { result: "failure", outputs: {} } }), true);
});

test("browser failure notification creates or updates one issue and sends the existing callback", () => {
  const [issue, callback] = browsers.jobs["notify-browser-failure"].steps;
  const JOBS = JSON.stringify({ browser: { result: "failure" }, lobby: { result: "success" } });
  for (const existing of ["", "42"]) {
    sandbox(({ run, calls }) => {
      assert.equal(run(issue, { JOBS, TESTED_SHA: mainSha, EXISTING: existing }).status, 0);
      assert.equal(run(callback, { JOBS, TESTED_SHA: mainSha, SECRET: "test-only-secret" }).status, 0);
      const recorded = calls();
      assert.equal(recorded.length, 2);
      assert.equal(recorded[0].args[3], existing ? "repos/o/r/issues/42/comments" : "repos/o/r/issues");
      assert.match(recorded[0].args.join(" "), /Failed jobs: browser/);
      const args = recorded[1].args;
      assert.ok(args.includes("https://api2.cursor.sh/automations/webhook/ed7760b3-d44f-5ff0-9e5c-8af3a26d99a9"));
      const payload = JSON.parse(args[args.indexOf("-d") + 1]);
      assert.equal(payload.workflow_job.conclusion, "failure");
      assert.equal(payload.workflow_job.head_branch, "main");
      assert.equal(payload.pull_request, undefined);
    });
  }
  sandbox(({ run, calls }) => {
    assert.notEqual(run(issue, { JOBS, FAIL_ISSUE: "1" }).status, 0);
    assert.equal(run(callback, { JOBS, SECRET: "" }).status, 0);
    assert.deepEqual(calls(), []);
  });
});
