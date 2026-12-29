import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  checkHeaderLines,
  parseRegistryYaml,
  validateRegistry,
  loadRegistry,
  resolveOwnerPair,
  planLabels,
  attentionReasons,
  buildOwnerNote,
  findOwnerNote,
  noteMarker,
  runOwnerLabels,
} from "./pr-owner-labels.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const registryText = read("docs/bots/owners.yml");
const registry = loadRegistry(new URL("../docs/bots/owners.yml", import.meta.url).pathname);

// --- registry ---------------------------------------------------------------

test("committed registry is valid and maps the known owner pairs", () => {
  assert.deepEqual(registry.errors, []);
  assert.equal(registry.owners.get("jayeshvenkat/grok-bot").label, "actor:grok-bot");
  assert.equal(registry.owners.get("vsundramurthy/chatgpt").label, "actor:chatgpt");
  assert.equal(registry.owners.get("vsundramurthy/claude").label, "actor:claude");
  for (const o of registry.owners.values()) assert.equal(o.build_agent, "Build Agent");
});

test("registry header says Jayesh's future dashboard will edit it", () => {
  assert.match(registryText, /Jayesh's future dashboard will edit this file/);
});

test("registry lists maintainer agents with their stages", () => {
  const ci = registry.maintainers.find((m) => m.agent === "CI Agent");
  const review = registry.maintainers.find((m) => m.agent === "Code Review Agent");
  assert.deepEqual(ci.stages, ["admission", "ci-notes", "merge"]);
  assert.deepEqual(review.stages, ["review", "lesson-catalog"]);
});

test("registry validation rejects bad labels, duplicates and missing maintainers", () => {
  const bad = validateRegistry(parseRegistryYaml(`version: 1
owners:
  - login: a-user
    actor: grok-bot
    build_agent: Build Agent
    label: actor:other
  - login: a-user
    actor: grok-bot
    build_agent: Build Agent
    label: actor:grok-bot
maintainers:
  - agent: CI Agent
    stages:
      - admission
`));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /label must be/.test(e)));
  assert.ok(bad.errors.some((e) => /duplicate owner pair/.test(e)));
  assert.ok(bad.errors.some((e) => /Code Review Agent/.test(e)));
  const noHeader = validateRegistry(parseRegistryYaml("version: 1\nowners: []\n"), { rawText: "version: 1" });
  assert.ok(noHeader.errors.some((e) => /dashboard/.test(e)));
});

// --- owner resolution -------------------------------------------------------

test("resolves plain, bulleted and bold Lifecycle-Owner lines case-insensitively", () => {
  for (const body of [
    "Lifecycle-Owner: jayeshVenkat (grok-bot)",
    "- Lifecycle-Owner: jayeshVenkat (grok-bot)",
    "**Lifecycle owner:** JayeshVenkat (Grok Bot)",
  ]) {
    const r = resolveOwnerPair(body, registry.owners);
    assert.equal(r.ok, true, body);
    assert.equal(r.entry.label, "actor:grok-bot");
  }
});

test("missing, malformed and unregistered owners are problems", () => {
  assert.match(resolveOwnerPair("Feedback: #1", registry.owners).reason, /missing/);
  assert.match(resolveOwnerPair("Lifecycle-Owner: nobody", registry.owners).reason, /malformed/);
  assert.match(resolveOwnerPair("Lifecycle-Owner: someoneelse (gemini)", registry.owners).reason, /unregistered/);
  // Same actor under a different login is a different pair.
  assert.equal(resolveOwnerPair("Lifecycle-Owner: vsundramurthy (grok-bot)", registry.owners).ok, false);
});

test("label plan adds the registered label and removes other registered actor labels only", () => {
  const entry = registry.owners.get("jayeshvenkat/grok-bot");
  assert.deepEqual(planLabels(["ci:admitted"], entry, registry.owners), { add: ["actor:grok-bot"], remove: [] });
  assert.deepEqual(planLabels(["actor:grok-bot"], entry, registry.owners), { add: [], remove: [] });
  assert.deepEqual(planLabels(["actor:claude", "actor:custom"], entry, registry.owners), { add: ["actor:grok-bot"], remove: ["actor:claude"] });
});

// --- notes ------------------------------------------------------------------

const SHA = "a".repeat(40);

test("attention reasons cover draft, conflicting, needs-main and ci-stopped on this head only", () => {
  assert.deepEqual(attentionReasons({ isDraft: false, mergeable: "clean", comments: [], headSha: SHA }), []);
  assert.deepEqual(attentionReasons({ isDraft: true, mergeable: "CONFLICTING", comments: [], headSha: SHA }), ["draft", "conflicting"]);
  const comments = [
    { body: `<!-- ci-needs-main:${SHA} -->` },
    { body: `<!-- ci-stopped:${"b".repeat(40)} -->` },
  ];
  assert.deepEqual(attentionReasons({ isDraft: false, mergeable: "clean", comments, headSha: SHA }), ["needs-main"]);
});

test("owner note carries the hidden marker and the owner", () => {
  const owner = resolveOwnerPair("Lifecycle-Owner: vsundramurthy (claude)", registry.owners);
  const note = buildOwnerNote({ headSha: SHA, owner, reasons: ["draft"] });
  assert.ok(note.startsWith(noteMarker(SHA)));
  assert.match(note, /vsundramurthy \(claude\), Build Agent/);
  assert.doesNotMatch(note, /rerun/i);
  assert.equal(findOwnerNote([{ id: 1, body: note }], SHA).id, 1);
  assert.equal(findOwnerNote([{ id: 1, body: note }], "b".repeat(40)), null);
});

// --- run --------------------------------------------------------------------

function fakeClient(prs, comments = {}) {
  const calls = [];
  const store = structuredClone(comments);
  return {
    calls,
    store,
    async listOpenPullRequests() { return prs.map((p) => ({ ...p, mergeable_state: undefined })); },
    async getPullRequest(n) { return prs.find((p) => p.number === n); },
    async listComments(n) { return store[n] ?? []; },
    async addLabels(n, labels) { calls.push(["add", n, ...labels]); },
    async removeLabel(n, l) { calls.push(["remove", n, l]); },
    async createComment(n, body) { calls.push(["create", n]); (store[n] ??= []).push({ id: 100 + calls.length, body }); },
    async updateComment(id, body) {
      calls.push(["update", id]);
      for (const list of Object.values(store)) for (const c of list) if (c.id === id) c.body = body;
    },
  };
}

const hdr = (owner) => "Feedback: #1\nLifecycle-Owner: " + owner;
const pr = (number, owner, extra = {}) => ({
  number, body: hdr(owner), state: "open", draft: false, mergeable_state: "clean", labels: [], head: { sha: SHA }, ...extra,
});
const quiet = () => {};
const noWait = async () => {};

test("backfill labels unlabeled PRs and posts one note per head, updating instead of reposting", async () => {
  const prs = [
    pr(1, "jayeshVenkat (grok-bot)", { draft: true }),
    pr(2, "vsundramurthy (chatgpt)", { labels: [{ name: "actor:chatgpt" }] }),
  ];
  const client = fakeClient(prs);
  let r = await runOwnerLabels({ client, registry, log: quiet, wait: noWait });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(client.calls, [["add", 1, "actor:grok-bot"], ["create", 1]]);
  prs[0].labels = [{ name: "actor:grok-bot" }];
  r = await runOwnerLabels({ client, registry, log: quiet, wait: noWait });
  assert.equal(client.calls.filter((c) => c[0] === "create").length, 1);
  prs[0].mergeable_state = "dirty";
  await runOwnerLabels({ client, registry, log: quiet, wait: noWait });
  assert.equal(client.calls.filter((c) => c[0] === "create").length, 1);
  assert.equal(client.calls.filter((c) => c[0] === "update").length, 1);
  assert.match(client.store[1][0].body, /conflicts with main/);
});

test("missing or unregistered owner fails the check", async () => {
  const client = fakeClient([pr(3, "", { body: "Feedback: #1\nno owner" }), pr(4, "nobody (gemini)")]);
  const r = await runOwnerLabels({ client, registry, log: quiet, wait: noWait });
  assert.ok(r.problems.some((p) => /#3: missing/.test(p)));
  assert.ok(r.problems.some((p) => /#4: unregistered/.test(p)));
});

test("pull request events handle only that PR, and read-only runs write nothing", async () => {
  const prs = [pr(5, "jayeshVenkat (grok-bot)", { draft: true }), pr(6, "x")];
  const client = fakeClient(prs);
  const r = await runOwnerLabels({ client, registry, prNumber: 5, canWrite: false, log: quiet, wait: noWait });
  assert.equal(r.checked, 1);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(client.calls, []);
});

test("a PR that no longer needs attention gets no new note", async () => {
  const client = fakeClient([pr(7, "jayeshVenkat (grok-bot)", { labels: [{ name: "actor:grok-bot" }] })]);
  await runOwnerLabels({ client, registry, log: quiet, wait: noWait });
  assert.deepEqual(client.calls, []);
});

// --- workflow and docs ------------------------------------------------------

test("workflow is cheap, safe and never dispatches or uses pull_request_target", () => {
  const wf = read(".github/workflows/pr-owner-labels.yml");
  assert.doesNotMatch(wf, /^\s*pull_request_target\s*:/m);
  assert.match(wf, /types: \[opened, edited, synchronize, reopened\]/);
  assert.match(wf, /branches: \[main\]/);
  assert.match(wf, /cron: "\*\/30 \* \* \* \*"/);
  assert.match(wf, /group: pr-owner-labels/);
  assert.match(wf, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(wf, /runs-on: ubuntu-latest/);
  assert.equal((wf.match(/runs-on:/g) ?? []).length, 1);
  assert.doesNotMatch(wf, /actions: write|contents: write/);
  for (const name of readdirSync(new URL("../.github/workflows/", import.meta.url))) {
    assert.doesNotMatch(read(".github/workflows/" + name), /^\s*pull_request_target\s*:/m, name);
  }
});

test("ownership contract is published and linked from CONTRIBUTING.md", () => {
  const doc = read("docs/bots/ownership.md");
  for (const term of ["Lifecycle-Owner: <github-login> (<actor>)", "one account per actor", "owner-blind", "CI Agent", "Code Review Agent", "owners.yml"]) {
    assert.ok(doc.includes(term), term);
  }
  assert.match(read("CONTRIBUTING.md"), /docs\/bots\/ownership\.md/);
  assert.match(read("docs/bots/maintainer/ci.md"), /ownership\.md/);
  assert.match(read("docs/bots/maintainer/code-review.md"), /ownership\.md/);
});

// --- header lines -----------------------------------------------------------

test("header lines must be Feedback then Lifecycle-Owner at the top", () => {
  assert.deepEqual(checkHeaderLines("Feedback: #350\nLifecycle-Owner: jayeshVenkat (grok-bot)\n\n## Summary"), []);
  assert.deepEqual(checkHeaderLines("Feedback: `#350`\r\n- Lifecycle-Owner: jayeshVenkat (grok-bot)"), []);
  assert.ok(checkHeaderLines("## Summary\nFeedback: #350\nLifecycle-Owner: jayeshVenkat (grok-bot)").some((p) => /line 1/.test(p)));
  assert.ok(checkHeaderLines("\nFeedback: #350\nLifecycle-Owner: jayeshVenkat (grok-bot)").length > 0);
  assert.ok(checkHeaderLines("Feedback: #350\n\nLifecycle-Owner: jayeshVenkat (grok-bot)").some((p) => /line 2/.test(p)));
  assert.equal(checkHeaderLines("Lifecycle-Owner: jayeshVenkat (grok-bot)\nFeedback: #350").length, 2);
});

test("Feedback line must not link to a pull request or issue", () => {
  const owner = "\nLifecycle-Owner: vsundramurthy (chatgpt)";
  assert.ok(checkHeaderLines("Feedback: [#268](https://github.com/Jayesh-Gaming-World/Game-Arena/pull/268)" + owner).some((p) => /must not link/.test(p)));
  assert.ok(checkHeaderLines("Feedback: https://github.com/Jayesh-Gaming-World/Game-Arena/issues/268" + owner).some((p) => /must not link/.test(p)));
  assert.deepEqual(checkHeaderLines("Feedback: #268" + owner), []);
});

test("a misplaced header fails the labeler check", async () => {
  const client = fakeClient([pr(8, "", { body: "## Summary\nFeedback: #1\nLifecycle-Owner: jayeshVenkat (grok-bot)", labels: [{ name: "actor:grok-bot" }] })]);
  const r = await runOwnerLabels({ client, registry, log: quiet, wait: noWait });
  assert.ok(r.problems.some((p) => /#8: line 1/.test(p)));
});

test("PR template starts with the Feedback and Lifecycle-Owner lines", () => {
  const lines = read(".github/PULL_REQUEST_TEMPLATE.md").split("\n");
  assert.equal(lines[0], "Feedback: #<id>");
  assert.equal(lines[1], "Lifecycle-Owner: <github_login> (<actor>)");
});

test("enforce-rules still accepts a body whose first two lines are the headers", async () => {
  const { evaluatePrRules } = await import("./check_pr_rules.mjs");
  for (const fb of ["Feedback: #350", "Feedback: `#350`"]) {
    const r = evaluatePrRules({ author: "jayeshVenkat", title: "Add owner registry (#350)", body: fb + "\nLifecycle-Owner: jayeshVenkat (grok-bot)\n\n## Summary\n", files: [] });
    assert.equal(r.ok, true, fb + " " + r.errors.join(" "));
  }
});
