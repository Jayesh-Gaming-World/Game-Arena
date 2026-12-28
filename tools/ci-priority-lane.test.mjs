// Feedback #272: priority:critical and priority:high CI lanes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  CRITICAL_LABEL,
  HIGH_LABEL,
  evaluatePriorityLabels,
  isHealthyCancelledRun,
  isUnrelatedLabelEvent,
  laneForPullRequest,
  lastLabelAppliers,
  preemptableRuns,
  runBelongsToPullRequest,
  supersededDuplicateRuns,
  yieldedRunIds,
} from "./ci-priority-lane.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const yaml = (await import("/tmp/gb-220/client/node_modules/js-yaml/index.js").catch(() => null));

test("lane selection: critical, high, ready-for-review and standard drafts", () => {
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: CRITICAL_LABEL }] }), "critical");
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: HIGH_LABEL }] }), "high");
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: CRITICAL_LABEL }, { name: HIGH_LABEL }] }), "critical");
  assert.equal(laneForPullRequest({ draft: true, labels: [{ name: "actor:grok-bot" }] }), "draft");
  assert.equal(laneForPullRequest({ draft: false, labels: [] }), "fast");
  assert.equal(laneForPullRequest({ draft: false, labels: [{ name: HIGH_LABEL }] }), "fast");
  assert.equal(laneForPullRequest({ draft: false, labels: [{ name: CRITICAL_LABEL }] }), "fast");
});

test("only priority labels are promotion events", () => {
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", "actor:grok-bot"), true);
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", "actor:chatgpt"), true);
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", CRITICAL_LABEL), false);
  assert.equal(isUnrelatedLabelEvent("pull_request", "labeled", HIGH_LABEL), false);
  assert.equal(isUnrelatedLabelEvent("pull_request", "synchronize", "actor:grok-bot"), false);
});

test("maintainer check uses the last labeled event across pages", () => {
  const events = [
    { id: 1, event: "labeled", created_at: "2026-12-28T10:00:00Z", actor: { login: "jayeshVenkat" }, label: { name: HIGH_LABEL } },
    { id: 2, event: "unlabeled", created_at: "2026-12-28T10:01:00Z", actor: { login: "jayeshVenkat" }, label: { name: HIGH_LABEL } },
    { id: 3, event: "labeled", created_at: "2026-12-28T10:02:00Z", actor: { login: "vsundramurthy" }, label: { name: HIGH_LABEL } },
    { id: 4, event: "labeled", created_at: "2026-12-28T10:03:00Z", actor: { login: "jayeshVenkat" }, label: { name: "actor:chatgpt" } },
  ];
  assert.equal(lastLabelAppliers(events)[HIGH_LABEL], "vsundramurthy");
  const bad = evaluatePriorityLabels({ labels: [HIGH_LABEL], events });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /applied by vsundramurthy/);
  assert.match(bad.errors[0], /only jayeshvenkat may apply/i);

  const ok = evaluatePriorityLabels({
    labels: [CRITICAL_LABEL],
    events: [{ id: 9, event: "labeled", created_at: "2026-12-28T11:00:00Z", actor: { login: "JayeshVenkat" }, label: { name: CRITICAL_LABEL } }],
  });
  assert.equal(ok.ok, true);

  const missing = evaluatePriorityLabels({ labels: [CRITICAL_LABEL], events: [] });
  assert.equal(missing.ok, false);
  assert.match(missing.errors[0], /no labeled event/);

  const none = evaluatePriorityLabels({ labels: ["actor:grok-bot"], events: [] });
  assert.equal(none.ok, true);
});

test("preemption targets only healthy lower-tier draft pull request runs", () => {
  const prs = [
    { number: 1, draft: true, labels: [{ name: CRITICAL_LABEL }], head: { sha: "aaa", ref: "crit", repo: { full_name: "o/r" } } },
    { number: 2, draft: true, labels: [{ name: HIGH_LABEL }], head: { sha: "bbb", ref: "high", repo: { full_name: "o/r" } } },
    { number: 3, draft: true, labels: [], head: { sha: "ccc", ref: "draft", repo: { full_name: "o/r" } } },
    { number: 4, draft: false, labels: [], head: { sha: "ddd", ref: "ready", repo: { full_name: "o/r" } } },
    { number: 5, draft: true, labels: [{ name: CRITICAL_LABEL }], head: { sha: "eee", ref: "crit2", repo: { full_name: "o/r" } } },
  ];
  const run = (id, sha, branch, extra = {}) => ({
    id, head_sha: sha, head_branch: branch, event: "pull_request", status: "in_progress",
    path: ".github/workflows/lobby-smoke.yml", head_repository: { full_name: "o/r" }, ...extra,
  });
  const runs = [
    run(10, "aaa", "crit"),
    run(11, "bbb", "high"),
    run(12, "ccc", "draft"),
    run(13, "ddd", "ready"),
    run(14, "eee", "crit2"),
    run(15, "mainsha", "main", { event: "push" }),
    run(16, "ccc", "draft", { status: "completed" }),
  ];
  const targets = preemptableRuns(runs, prs, { criticalPrNumbers: [1] }).map((t) => t.run.id).sort();
  assert.deepEqual(targets, [11, 12]);
  assert.equal(runBelongsToPullRequest(run(15, "mainsha", "main", { event: "push" }), prs[2]), false);
});

test("resume only considers cancelled runs with no failed job", () => {
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, [{ conclusion: "cancelled" }, { conclusion: "success" }]), true);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "cancelled" }, [{ conclusion: "failure" }]), false);
  assert.equal(isHealthyCancelledRun({ status: "completed", conclusion: "failure" }, []), false);
  const ids = yieldedRunIds([
    { body: "[yielded-to-priority:critical] run=44 sha=abc123 [priority-lane-resume]" },
    { body: "[yielded-to-priority:critical] run=45 sha=other [priority-lane-resume]" },
  ], "abc123");
  assert.deepEqual([...ids], [44]);
});

test("workflow lanes, labeled gating, and queue rules", () => {
  const lobby = read(".github/workflows/lobby-smoke.yml");
  const multi = read(".github/workflows/multiplayer-browser.yml");
  const preview = read(".github/workflows/isolated-preview.yml");
  const promoter = read(".github/workflows/priority-lane.yml");
  for (const text of [lobby, multi, preview]) {
    assert.match(text, /queue: max/);
    assert.match(text, /cancel-in-progress: false/);
    assert.doesNotMatch(text.split(/\njobs:/)[0], /^\s*cancel-in-progress: true\s*$/m);
    assert.match(text, /draft-slot-/);
    assert.match(text, /priority:critical/);
    assert.match(text, /priority:high/);
    assert.doesNotMatch(text, /labeled/, "main CI workflows must not start on label events");
    assert.doesNotMatch(text, /ignored-label-event/);
    assert.doesNotMatch(text, /priority-promotion/);
    assert.match(text, /ready_for_review/);
  }
  assert.match(lobby, /&& 20/);
  assert.match(lobby, /&& 10/);
  assert.match(lobby, /\|\| 4/);
  assert.match(lobby, /node tools\/ci-priority-lane\.mjs check-labels/);
  assert.match(lobby, /node tools\/ci-priority-lane\.mjs gate/);
  assert.match(promoter, /types: \[labeled, ready_for_review\]/);
  assert.match(promoter, /github\.event\.label\.name == 'priority:critical'/);
  assert.match(promoter, /github\.event\.label\.name == 'priority:high'/);
  assert.doesNotMatch(promoter, /^\s*pull_request_target\s*:/m);
  assert.doesNotMatch(promoter, /rerun/);
  const files = readdirSync(new URL(".github/workflows/", root));
  assert.ok(files.includes("priority-lane.yml"));
  void yaml;
});

test("superseded priority runs are older duplicates of the same workflow", () => {
  const runs = [
    { id: 10, path: ".github/workflows/lobby-smoke.yml" },
    { id: 30, path: ".github/workflows/lobby-smoke.yml" },
    { id: 20, path: ".github/workflows/multiplayer-browser.yml" },
    { id: 11, path: ".github/workflows/isolated-preview.yml" },
  ];
  assert.deepEqual(supersededDuplicateRuns(runs).map((run) => run.id), [10]);
  assert.deepEqual(supersededDuplicateRuns(runs.filter((run) => run.id !== 30)), []);
  assert.doesNotMatch(read("tools/ci-priority-lane.mjs"), /priority-promotion/);
});
