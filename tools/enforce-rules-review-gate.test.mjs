import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { evaluateBaseGuard, publishPullRequestCheck, guardRecordAnnotation } from "./enforce_rules_base_guard.mjs";
import { checkGuardGate, GUARD_RECORD_TITLE } from "./enforce_rules_review_gate.mjs";
import { parseWorkflowYaml } from "./enforce_rules_job_guard.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const WORKFLOW = read(".github/workflows/lobby-smoke.yml");
const guardInstalled = existsSync(new URL("../.github/workflows/enforce-rules-guard.yml", import.meta.url));
const GUARD = parseWorkflowYaml(read(guardInstalled ? ".github/workflows/enforce-rules-guard.yml" : "tools/fixtures/enforce-rules-guard.yml"));
const LOBBY = ".github/workflows/lobby-smoke.yml";
const REPO = "Jayesh-Gaming-World/Game-Arena";
const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const RESPONSE = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function fixture() {
  const f = {
    sha: SHA,
    installed: true,
    checks: [],
    runs: new Map(),
    jobs: new Map(),
    annotations: new Map(),
    failures: new Set(),
    nextId: 100,
    nextRun: 1000,
    finalSha: null,
    prReads: 0,
  };
  f.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace("/repos/" + REPO, "");
    if (options.method === "POST" && path === "/check-runs") {
      const body = JSON.parse(options.body);
      const check = {
        ...body,
        id: ++f.nextId,
        app: { slug: "github-actions" },
        check_suite: { id: 1 },
      };
      f.checks.push(check);
      return RESPONSE(check, 201);
    }
    assert.ok(!options.method || options.method === "GET", "gate must only read");
    for (const failure of f.failures) if (path.includes(failure)) return RESPONSE({}, 500);
    const page = Number(u.searchParams.get("page") || 1);
    const per = Number(u.searchParams.get("per_page") || 100);
    const slice = (arr) => arr.slice((page - 1) * per, page * per);
    if (path === "") return RESPONSE({ default_branch: "main" });
    if (path === "/pulls/275") {
      f.prReads++;
      return RESPONSE({ number: 275, head: { sha: f.prReads > 1 && f.finalSha ? f.finalSha : f.sha } });
    }
    if (path === "/contents/.github/workflows/enforce-rules-guard.yml") {
      assert.equal(u.searchParams.get("ref"), "main");
      return f.installed ? RESPONSE({ type: "file" }) : RESPONSE({}, 404);
    }
    if (path === "/actions/workflows/enforce-rules-guard.yml") {
      return RESPONSE({ id: 7, path: ".github/workflows/enforce-rules-guard.yml" });
    }
    if (path === "/actions/workflows/enforce-rules-guard.yml/runs") {
      return RESPONSE({ workflow_runs: slice([...f.runs.values()]) });
    }
    let m;
    if ((m = /^\/commits\/([0-9a-f]+)\/check-runs$/.exec(path))) {
      assert.equal(u.searchParams.get("filter"), "all");
      // Return all fixtures so the gate itself must reject another SHA.
      return RESPONSE({ check_runs: slice(f.checks) });
    }
    if ((m = /^\/actions\/runs\/(\d+)$/.exec(path))) {
      const run = f.runs.get(Number(m[1]));
      return run ? RESPONSE(run) : RESPONSE({}, 404);
    }
    if ((m = /^\/check-suites\/(\d+)\/check-runs$/.exec(path))) {
      return RESPONSE({ check_runs: slice(f.jobs.get(Number(m[1])) || []) });
    }
    if ((m = /^\/check-runs\/(\d+)\/annotations$/.exec(path))) {
      return RESPONSE(slice(f.annotations.get(Number(m[1])) || []));
    }
    throw new Error("unexpected request " + url);
  };
  return f;
}

async function publish(f, conclusion = "success", opts = {}) {
  const runId = ++f.nextRun;
  const sha = opts.sha || f.sha;
  const check = await publishPullRequestCheck({
    repo: REPO, token: "test", sha, conclusion, summary: "result",
    fetchImpl: f.fetch, runId: String(runId), prNumber: opts.pr || 275,
  });
  const command = guardRecordAnnotation({ check, prNumber: opts.pr || 275, sha, conclusion, runId: String(runId) });
  const prefix = "::notice title=" + GUARD_RECORD_TITLE + "::";
  assert.ok(command.startsWith(prefix));
  const suite = runId + 10000;
  f.runs.set(runId, {
    id: runId,
    workflow_id: 7,
    path: ".github/workflows/enforce-rules-guard.yml",
    event: "workflow_run",
    head_branch: "main",
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    check_suite_id: suite,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-29T16:00:00Z",
    display_title: "Enforce rules guard " + sha,
  });
  f.jobs.set(suite, [{
    id: runId + 20000, name: "enforce-rules-guard", status: "completed", conclusion: "success",
    check_suite: { id: suite },
  }]);
  f.annotations.set(runId + 20000, [{
    title: GUARD_RECORD_TITLE, annotation_level: "notice", message: command.slice(prefix.length),
  }]);
  return { check, run: f.runs.get(runId) };
}

const gate = (f, extra = {}) => checkGuardGate({ repo: REPO, prNumber: 275, fetchImpl: f.fetch, token: "test", ...extra });

function collaborator(head) {
  const pair = { checked: true, baseText: WORKFLOW, headText: head };
  return evaluateBaseGuard({
    author: "vsundramurthy",
    title: "Tune browser CI (#249)",
    body: "Feedback: #249\nLifecycle-Owner: jayeshVenkat (grok-bot)",
    files: [LOBBY],
    workflowGuard: pair,
    workflowTexts: { [LOBBY]: pair },
  });
}

for (const [label, replacement] of [
  ["renames", "name: Renamed lobby\n"],
  ["removes", ""],
]) {
  test("collaborator " + label + " the Lobby startup name and rewrites enforce-rules: the absent guard blocks review and merge", async () => {
    assert.match(WORKFLOW, /^name: Lobby startup\n/);
    const original = 'node tools/check_pr_rules.mjs pr-rules-input.json';
    assert.ok(WORKFLOW.includes(original));
    const head = WORKFLOW.replace(/^name: Lobby startup\n/, replacement).replace(original, "exit 0");
    const name = parseWorkflowYaml(head).name ?? ".github/workflows/lobby-smoke.yml";
    assert.equal(GUARD.on.workflow_run.workflows.includes(name), false);
    const evaluated = collaborator(head);
    assert.equal(evaluated.ok, false);
    assert.match(evaluated.errors.join("\n"), /jobs\.enforce-rules .* was modified/);
    assert.match(evaluated.errors.join("\n"), /workflow name of/);

    // The renamed workflow never starts the default-branch guard. Other green
    // checks, including a rewritten enforce-rules job, do not replace it.
    const f = fixture();
    f.checks.push({
      id: 1, name: "enforce-rules", head_sha: SHA, status: "completed", conclusion: "success",
      app: { slug: "github-actions" },
    });
    const result = await gate(f);
    assert.equal(result.ok, false);
    assert.match(result.reason, /missing guard result blocks review and merge/);
  });
}

test("a trusted successful guard check on the current head allows review and merge", async () => {
  const f = fixture();
  await publish(f);
  const result = await gate(f, { expectedSha: SHA });
  assert.equal(result.ok, true, result.reason);
});

test("a missing guard check blocks review and merge, including when only an older head passed", async () => {
  const f = fixture();
  assert.equal((await gate(f)).ok, false);
  await publish(f, "success", { sha: OLD });
  const result = await gate(f);
  assert.equal(result.ok, false);
  assert.match(result.reason, /missing guard result/);
});

test("failed, pending, skipped, neutral and cancelled trusted guard results block", async () => {
  for (const conclusion of ["failure", "skipped", "neutral", "cancelled", "timed_out", null]) {
    const f = fixture();
    await publish(f, conclusion);
    assert.equal((await gate(f)).ok, false, String(conclusion));
  }
  const f = fixture();
  await publish(f);
  const check = f.checks[0];
  check.status = "in_progress";
  check.conclusion = null;
  assert.equal((await gate(f)).ok, false);
});

test("the latest trusted result decides, and failed guard workflows or pending newer runs block", async () => {
  const f = fixture();
  await publish(f, "success");
  const last = await publish(f, "failure");
  assert.equal((await gate(f)).ok, false);

  // Changing the visible check cannot override the trusted record.
  f.checks.find((c) => c.id === last.check.id).conclusion = "success";
  assert.equal((await gate(f)).ok, false);

  await publish(f, "success");
  assert.equal((await gate(f)).ok, true);

  const g = fixture();
  const p = await publish(g);
  p.run.status = "in_progress";
  p.run.conclusion = null;
  assert.equal((await gate(g)).ok, false);
  p.run.status = "completed";
  p.run.conclusion = "failure";
  assert.equal((await gate(g)).ok, false);
  p.run.conclusion = "success";

  g.runs.set(5000, { ...p.run, id: 5000, status: "in_progress", conclusion: null });
  const blocked = await gate(g);
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /Newer default-branch guard run/);
});

test("checks supplied by a pull request workflow or another app cannot satisfy the gate", async () => {
  const f = fixture();
  const forged = {
    id: 9000, name: "enforce-rules-guard", head_sha: SHA, status: "completed", conclusion: "success",
    app: { slug: "github-actions" }, check_suite: { id: 55 },
  };
  f.checks.push(forged);
  assert.equal((await gate(f)).ok, false);

  // A pull request workflow run cannot vouch for its own check.
  f.runs.set(2000, {
    id: 2000, workflow_id: 8, path: ".github/workflows/fake.yml", event: "pull_request",
    head_branch: "feature", repository: { full_name: REPO }, head_repository: { full_name: REPO },
    check_suite_id: 55, status: "completed", conclusion: "success",
    display_title: "forged",
  });
  forged.external_id = "enforce-rules-guard:2000:275";
  assert.equal((await gate(f)).ok, false);

  // Pointing a forged check at a real guard run does not authenticate it.
  const real = await publish(f, "failure");
  forged.external_id = real.check.external_id;
  assert.equal((await gate(f)).ok, false);

  forged.app = { slug: "another-app" };
  assert.equal((await gate(f)).ok, false);

  const other = fixture();
  await publish(other, "success", { pr: 276 });
  assert.equal((await gate(other)).ok, false);
  other.checks[0].external_id = real.check.external_id;
  assert.equal((await gate(other)).ok, false);
});

test("guard records must come from the default-branch workflow_run", async () => {
  for (const change of [
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { path: ".github/workflows/other.yml" },
    { workflow_id: 99 },
    { head_branch: "feature" },
    { head_repository: { full_name: "someone/fork" } },
  ]) {
    const f = fixture();
    const { run } = await publish(f);
    Object.assign(run, change);
    assert.equal((await gate(f)).ok, false, JSON.stringify(change));
  }
  const f = fixture();
  await publish(f);
  for (const key of f.annotations.keys()) f.annotations.set(key, []);
  assert.equal((await gate(f)).ok, false);
});

test("a forged newer success does not replace a trusted result, and later pages are read", async () => {
  const f = fixture();
  await publish(f, "success");
  for (let i = 0; i < 110; i++) {
    f.checks.push({
      id: 5000 + i, name: "enforce-rules-guard", head_sha: SHA, status: "completed", conclusion: "success",
      app: { slug: "github-actions" }, external_id: "enforce-rules-guard:99999:275",
    });
  }
  const first = await gate(f);
  assert.equal(first.ok, true, first.reason);
  await publish(f, "failure");
  assert.equal((await gate(f)).ok, false);
});

test("API errors and a changed head fail closed", async () => {
  for (const failure of ["/contents/", "/check-runs", "/annotations", "/actions/runs/", "/actions/workflows/"]) {
    const f = fixture();
    await publish(f);
    f.failures.add(failure);
    const result = await gate(f);
    assert.equal(result.ok, false, failure);
    assert.match(result.reason, /failing closed/);
  }
  const f = fixture();
  await publish(f);
  assert.equal((await gate(f, { expectedSha: OLD })).ok, false);
  f.prReads = 0;
  f.finalSha = OLD;
  assert.equal((await gate(f)).ok, false);
});

test("only the default branch determines the initial bootstrap exception", async () => {
  const f = fixture();
  f.installed = false;
  const initial = await gate(f);
  assert.equal(initial.ok, true);
  assert.equal(initial.bootstrap, true);
  f.installed = true;
  assert.equal((await gate(f)).ok, false);
});

const APPROVAL = {
  headSha: SHA,
  reviews: [{ id: 1, state: "APPROVED", commit_id: SHA, submitted_at: "2026-12-29T12:00:00Z", user: { login: "maintainer", type: "User" } }],
  trustedApprovers: ["maintainer"],
};

function workflowChange(text, author = "vsundramurthy", path = ".github/workflows/fake.yml") {
  return evaluateBaseGuard({
    ...(author === "approved" ? APPROVAL : {}),
    author,
    title: "Tune browser CI (#249)",
    body: "Feedback: #249\nLifecycle-Owner: jayeshVenkat (grok-bot)",
    files: [path],
    workflowGuard: path === LOBBY ? { checked: true, baseText: WORKFLOW, headText: text } : null,
    workflowTexts: { [path]: { checked: true, baseText: path === LOBBY ? WORKFLOW : null, headText: text } },
  });
}

test("collaborators cannot add workflows that can publish enforce-rules-guard", () => {
  const workflow = (permissions, jobExtra = "", jobId = "fake") =>
    "name: Fake\non:\n  pull_request:\n" + permissions + "jobs:\n  " + jobId + ":\n    runs-on: ubuntu-latest\n" +
    jobExtra + "    steps:\n      - run: exit 0\n";
  const cases = [
    workflow("permissions:\n  checks: write\n"),
    workflow("permissions: write-all\n"),
    workflow(""),
    workflow("permissions:\n  statuses: write\n"),
    workflow("permissions:\n  contents: read\n", "    permissions:\n      checks: write\n"),
    workflow("permissions:\n  contents: read\n", "    name: enforce-rules-guard\n"),
    workflow("permissions: {}\n", "", "enforce-rules-guard"),
    workflow("permissions:\n  contents: read\n", "    permissions: write-all\n"),
  ];
  for (const text of cases) {
    const result = workflowChange(text);
    assert.equal(result.ok, false, text);
    assert.match(result.errors.join("\n"), /enforce-rules-guard/);
    assert.equal(workflowChange(text, "jayeshVenkat").ok, false, "unapproved owner: " + text);
  assert.equal(workflowChange(text, "approved").ok, true, "approved: " + text);
  }
  const safe = workflow("permissions:\n  contents: read\n");
  assert.equal(workflowChange(safe).ok, true, workflowChange(safe).errors.join("\n"));

  const lobby = WORKFLOW.replace("  plan:\n", "  plan:\n    permissions:\n      checks: write\n");
  assert.notEqual(lobby, WORKFLOW);
  const changedLobby = workflowChange(lobby, "vsundramurthy", LOBBY);
  assert.equal(changedLobby.ok, false);
  assert.match(changedLobby.errors.join("\n"), /can publish checks/);
});

test("collaborators cannot change the review and merge gate", () => {
  const result = evaluateBaseGuard({
    author: "vsundramurthy",
    title: "Tune browser CI (#249)",
    body: "Feedback: #249\nLifecycle-Owner: jayeshVenkat (grok-bot)",
    files: ["tools/enforce_rules_review_gate.mjs"],
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /default-branch enforce-rules guard is protected/);
});

test("guard workflow and review instructions use the default-branch gate", () => {
  assert.equal(GUARD["run-name"], "Enforce rules guard " + "$" + "{{ github.event.workflow_run.head_sha }}");
  for (const path of [
    "docs/ci.md", "CONTRIBUTING.md", "CLAUDE.md", "docs/pr-lifecycle-claims.md",
    "docs/agents/maintainer/ci.md", "docs/agents/maintainer/code-review.md", "backend/app/feedback_mcp.py",
  ]) {
    const text = read(path);
    // The rule documentation is updated separately along with the guard workflow.
    if (!guardInstalled && path !== "backend/app/feedback_mcp.py") continue;
    assert.ok(text.includes("tools/enforce_rules_review_gate.mjs"), path + " must name the review and merge gate");
  }
});

test("the review gate rechecks approvals made or dismissed after the default-branch guard", async () => {
  const { inspectPullRequest } = await import("./enforce_rules_base_guard.mjs");
  const base = "c".repeat(40);
  const review = (over = {}) => ({
    id: 1, state: "APPROVED", commit_id: SHA, submitted_at: "2026-12-29T12:00:00Z",
    user: { login: "maintainer", type: "User" }, ...over,
  });

  async function scenario(initialReviews) {
    const f = fixture();
    f.reviews = initialReviews;
    f.permission = "admin";
    f.reviewError = false;
    const original = f.fetch;
    f.fetch = async (url, options = {}) => {
      const u = new URL(url);
      const path = u.pathname.replace("/repos/" + REPO, "");
      if (path === "/pulls/275") {
        const res = await original(url, options);
        const data = await res.json();
        return RESPONSE({
          ...data,
          user: { login: "vsundramurthy" },
          title: "Tune browser CI (#249)",
          body: "Feedback: #249\nLifecycle-Owner: jayeshVenkat (grok-bot)",
          base: { sha: base },
        });
      }
      if (path === "/pulls/275/files") return RESPONSE([{ filename: "tools/enforce_rules_review_gate.mjs", status: "modified" }]);
      if (path.startsWith("/compare/")) return RESPONSE({ merge_base_commit: { sha: base } });
      if (path === "/pulls/275/reviews") return f.reviewError ? RESPONSE({}, 500) : RESPONSE(f.reviews);
      if (path === "/collaborators/maintainer/permission") return RESPONSE({ permission: f.permission });
      if (path.startsWith("/collaborators/")) return RESPONSE({ permission: "write" });
      return original(url, options);
    };
    const pr = await (await f.fetch("https://api.github.com/repos/" + REPO + "/pulls/275")).json();
    const inspected = await inspectPullRequest({ pr, repo: REPO, token: "test", fetchImpl: f.fetch });
    const conclusion = inspected.result.ok ? "success" : "failure";
    const published = await publish(f, conclusion);
    const annotation = f.annotations.get(published.run.id + 20000)[0];
    annotation.message = guardRecordAnnotation({
      check: published.check, prNumber: 275, sha: SHA, conclusion,
      runId: String(published.run.id),
      approvalPending: inspected.result.approvalPending,
      approvalDependent: inspected.approvalDependent,
    }).split("::").slice(2).join("::");
    return { f, inspected };
  }

  const pending = await scenario([]);
  assert.equal(pending.inspected.result.ok, false);
  assert.equal(pending.inspected.result.approvalPending, true);
  assert.equal((await gate(pending.f)).ok, false);

  for (const invalid of [
    review({ commit_id: OLD }),
    review({ user: { login: "vsundramurthy", type: "User" } }),
    review({ user: { login: "maintainer", type: "Bot" } }),
    review({ user: { login: "collaborator", type: "User" } }),
  ]) {
    pending.f.reviews = [invalid];
    assert.equal((await gate(pending.f)).ok, false, JSON.stringify(invalid));
  }

  pending.f.reviews = [review()];
  const allowed = await gate(pending.f);
  assert.equal(allowed.ok, true, allowed.reason);
  pending.f.permission = "write";
  assert.equal((await gate(pending.f)).ok, false);
  pending.f.permission = "admin";
  pending.f.reviewError = true;
  assert.equal((await gate(pending.f)).ok, false);
  pending.f.reviewError = false;
  pending.f.reviews = [review({ state: "DISMISSED" })];
  assert.equal((await gate(pending.f)).ok, false);

  const approved = await scenario([review()]);
  assert.equal(approved.inspected.result.ok, true);
  assert.equal((await gate(approved.f)).ok, true);
  approved.f.reviews = [review({ state: "DISMISSED" })];
  assert.equal((await gate(approved.f)).ok, false);
});
