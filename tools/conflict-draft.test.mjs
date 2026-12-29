// Conflict-draft backstop workflow and tools/conflict-draft.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  ADMITTED_LABEL,
  UNKNOWN_RETRY_DELAYS_MS,
  buildConflictNote,
  conflictMarker,
  createGitHubClient,
  hasConflictNote,
  planAction,
  readMergeableWithRetry,
  resolveOwner,
  runConflictDraft,
} from "./conflict-draft.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

test("workflow runs only on pushes to main and manual dispatch, with narrow permissions and its own group", () => {
  const doc = yaml.load(read(".github/workflows/conflict-draft.yml"));
  const on = doc.on ?? doc[true];
  assert.deepEqual(Object.keys(on).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(on.push.branches, ["main"]);
  assert.deepEqual(doc.permissions, { contents: "read", "pull-requests": "write", issues: "write" });
  assert.equal(doc.concurrency.group, "conflict-draft-backstop");
  assert.equal(doc.concurrency["cancel-in-progress"], false);
  assert.ok(!doc.concurrency.group.includes("lobby"), "group is not shared with Lobby startup");
  const jobs = Object.values(doc.jobs);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]["runs-on"], "ubuntu-24.04");
  assert.equal(jobs[0].permissions, undefined);
  const text = read(".github/workflows/conflict-draft.yml");
  assert.match(text, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(text, /run: node tools\/conflict-draft\.mjs/);
  assert.doesNotMatch(text, /git push|gh workflow|workflow_dispatch.*-f|secrets\./);
  for (const other of ["lobby-smoke.yml", "multiplayer-browser.yml", "isolated-preview.yml"]) {
    const group = yaml.load(read(".github/workflows/" + other)).concurrency?.group ?? "";
    assert.ok(!String(group).includes("conflict-draft"), other + " does not share the backstop group");
  }
});

test("UNKNOWN mergeable is retried with 2/4/8/8 s backoff and stops once known", async () => {
  assert.deepEqual(UNKNOWN_RETRY_DELAYS_MS, [2000, 4000, 8000, 8000]);
  const waits = [];
  const states = ["UNKNOWN", "UNKNOWN", "CONFLICTING"];
  const result = await readMergeableWithRetry(async () => states.shift(), { sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(result, { mergeable: "CONFLICTING", attempts: 3 });
  assert.deepEqual(waits, [2000, 4000]);
});

test("UNKNOWN mergeable gives up after 5 reads", async () => {
  const waits = [];
  let reads = 0;
  const result = await readMergeableWithRetry(async () => { reads += 1; return "UNKNOWN"; }, { sleep: async (ms) => waits.push(ms) });
  assert.equal(reads, 5);
  assert.deepEqual(waits, [2000, 4000, 8000, 8000]);
  assert.equal(result.mergeable, "UNKNOWN");
});

test("a known mergeable on the first read is not retried", async () => {
  let reads = 0;
  const result = await readMergeableWithRetry(async () => { reads += 1; return "MERGEABLE"; }, { sleep: async () => assert.fail("no sleep") });
  assert.equal(reads, 1);
  assert.equal(result.mergeable, "MERGEABLE");
});

test("marker check matches only the current head", () => {
  const comments = [{ body: conflictMarker(SHA_A) + "\nold note" }, { body: "unrelated" }];
  assert.equal(conflictMarker(SHA_A), "<!-- ci-conflict:" + SHA_A + " -->");
  assert.equal(hasConflictNote(comments, SHA_A), true);
  assert.equal(hasConflictNote(comments, SHA_B), false);
  assert.equal(hasConflictNote([], SHA_A), false);
});

test("plan: conflicting PRs are drafted, label removed only when present, note skipped when it exists", () => {
  assert.deepEqual(planAction({ isDraft: false, mergeable: "CONFLICTING", labels: [ADMITTED_LABEL], noteExists: false }),
    { act: true, convertToDraft: true, removeAdmitted: true, postNote: true, reason: "conflicting" });
  assert.deepEqual(planAction({ isDraft: false, mergeable: "CONFLICTING", labels: [], noteExists: false }),
    { act: true, convertToDraft: true, removeAdmitted: false, postNote: true, reason: "conflicting" });
  // Note exists but the PR is ready again: still draft it, do not re-post.
  const again = planAction({ isDraft: false, mergeable: "CONFLICTING", labels: [ADMITTED_LABEL], noteExists: true });
  assert.equal(again.act, true);
  assert.equal(again.convertToDraft, true);
  assert.equal(again.removeAdmitted, true);
  assert.equal(again.postNote, false);
  assert.equal(planAction({ isDraft: false, mergeable: "MERGEABLE", labels: [], noteExists: false }).act, false);
  assert.equal(planAction({ isDraft: false, mergeable: "UNKNOWN", labels: [], noteExists: false }).act, false);
  assert.equal(planAction({ isDraft: true, mergeable: "CONFLICTING", labels: [], noteExists: false }).act, false);
});

test("owner comes from the Lifecycle-Owner line, falling back to the PR author", () => {
  assert.deepEqual(resolveOwner("Feedback: #1\nLifecycle-Owner: jayeshVenkat (grok-bot)\n", "someone"),
    { login: "jayeshVenkat", actor: "grok-bot", source: "lifecycle-owner" });
  assert.deepEqual(resolveOwner("- **Lifecycle-Owner:** vsundramurthy (chatgpt)", "someone"),
    { login: "vsundramurthy", actor: "chatgpt", source: "lifecycle-owner" });
  assert.deepEqual(resolveOwner("no owner here", "octocat"), { login: "octocat", actor: "", source: "author" });
  assert.deepEqual(resolveOwner("Lifecycle-Owner: nonsense", "octocat"), { login: "octocat", actor: "", source: "author" });
  assert.deepEqual(resolveOwner(null, "octocat"), { login: "octocat", actor: "", source: "author" });
});

test("note starts with the head marker, addresses the owner, and asks to merge main without rebasing", () => {
  const note = buildConflictNote({ headSha: SHA_A, owner: resolveOwner("Lifecycle-Owner: jayeshVenkat (grok-bot)", "x") });
  assert.ok(note.startsWith("<!-- ci-conflict:" + SHA_A + " -->\n"));
  assert.match(note, /To jayeshVenkat \(grok-bot\) \(Lifecycle-Owner: jayeshVenkat \(grok-bot\)\)/);
  assert.match(note, /merge latest main/);
  assert.match(note, /no rebase/);
  assert.match(note, /resolve the conflicts/);
  assert.match(note, /push, and mark the PR ready/);
  assert.match(note, /You can mark this ready as soon as your fix is pushed/);
  const fallback = buildConflictNote({ headSha: SHA_B, owner: resolveOwner("", "octocat") });
  assert.match(fallback, /To @octocat \(PR author\)/);
});

function fakeClient(prs, comments = {}) {
  const calls = [];
  const byNumber = new Map(prs.map((p) => [p.number, { ...p }]));
  return {
    calls,
    prs: byNumber,
    async listOpenPullRequests() { calls.push(["list"]); return [...byNumber.values()].map((p) => ({ ...p })); },
    async getPullRequest(n) { calls.push(["get", n]); return { ...byNumber.get(n) }; },
    async listComments(n) { calls.push(["comments", n]); return comments[n] ?? []; },
    async convertToDraft(id) { calls.push(["draft", id]); for (const p of byNumber.values()) if (p.id === id) p.isDraft = true; },
    async removeLabel(n, label) { calls.push(["unlabel", n, label]); return true; },
    async postComment(n, body) { calls.push(["comment", n, body]); (comments[n] ??= []).push({ body }); },
  };
}

const pr = (number, extra = {}) => ({
  id: "PR_" + number, number, isDraft: false, mergeable: "MERGEABLE", body: "Lifecycle-Owner: jayeshVenkat (grok-bot)",
  headRefOid: SHA_A, author: { login: "jayeshVenkat" }, labels: { nodes: [] }, ...extra,
});

test("run drafts conflicting non-draft PRs, removes ci:admitted, posts one note, and leaves the rest", async () => {
  const client = fakeClient([
    pr(1, { mergeable: "CONFLICTING", labels: { nodes: [{ name: "ci:admitted" }, { name: "actor:grok-bot" }] } }),
    pr(2, { mergeable: "CONFLICTING" }),
    pr(3, { mergeable: "MERGEABLE", labels: { nodes: [{ name: "ci:admitted" }] } }),
    pr(4, { isDraft: true, mergeable: "CONFLICTING" }),
    pr(5, { mergeable: "CONFLICTING", headRefOid: SHA_B }),
    pr(6, { mergeable: "CONFLICTING", body: "", author: { login: "octocat" } }),
  ], { 5: [{ body: conflictMarker(SHA_B) + "\nearlier note" }] });
  const logs = [];
  const summary = await runConflictDraft({ client, log: (m) => logs.push(m), sleep: async () => {} });
  assert.deepEqual(summary.drafted.sort(), [1, 2, 5, 6]);
  const drafts = client.calls.filter((c) => c[0] === "draft").map((c) => c[1]).sort();
  assert.deepEqual(drafts, ["PR_1", "PR_2", "PR_5", "PR_6"]);
  assert.deepEqual(client.calls.filter((c) => c[0] === "unlabel"), [["unlabel", 1, "ci:admitted"]]);
  const posted = client.calls.filter((c) => c[0] === "comment");
  assert.deepEqual(posted.map((c) => c[1]).sort(), [1, 2, 6]);
  assert.ok(posted.find((c) => c[1] === 1)[2].startsWith(conflictMarker(SHA_A)));
  assert.match(posted.find((c) => c[1] === 6)[2], /To @octocat \(PR author\)/);
  assert.ok(!client.calls.some((c) => c[0] === "get" && c[1] === 4), "drafts are not inspected");
  assert.match(logs.at(-1), /^Summary: 5 non-draft of 6 open; drafted 4/);
});

test("run retries UNKNOWN and leaves a PR that stays UNKNOWN", async () => {
  const client = fakeClient([pr(7, { mergeable: "UNKNOWN" })]);
  const waits = [];
  const summary = await runConflictDraft({ client, log: () => {}, sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(summary.unknown, [7]);
  assert.deepEqual(waits, [2000, 4000, 8000, 8000]);
  assert.ok(!client.calls.some((c) => c[0] === "draft"));
});

test("run drafts a PR whose UNKNOWN resolves to CONFLICTING", async () => {
  const client = fakeClient([pr(8, { mergeable: "UNKNOWN" })]);
  let gets = 0;
  const orig = client.getPullRequest;
  client.getPullRequest = async (n) => { gets += 1; const p = await orig(n); return gets >= 2 ? { ...p, mergeable: "CONFLICTING" } : p; };
  const summary = await runConflictDraft({ client, log: () => {}, sleep: async () => {} });
  assert.deepEqual(summary.drafted, [8]);
});

test("one PR failing does not stop the others and is reported", async () => {
  const client = fakeClient([pr(9, { mergeable: "CONFLICTING" }), pr(10, { mergeable: "CONFLICTING" })]);
  client.convertToDraft = async (id) => { if (id === "PR_9") throw new Error("boom"); client.calls.push(["draft", id]); };
  const summary = await runConflictDraft({ client, log: () => {}, sleep: async () => {} });
  assert.deepEqual(summary.failed, [9]);
  assert.deepEqual(summary.drafted, [10]);
});

test("GitHub client paginates open PRs and comments and treats a missing label as removed", async () => {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push([init.method ?? "GET", url, init.body]);
    const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
    if (url.endsWith("/graphql")) {
      const { query, variables } = JSON.parse(init.body);
      if (query.includes("pullRequests(")) {
        if (!variables.cursor) return reply(200, { data: { repository: { pullRequests: { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [pr(1)] } } } });
        return reply(200, { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [pr(2)] } } } });
      }
      return reply(200, { data: { convertPullRequestToDraft: { pullRequest: { isDraft: true } } } });
    }
    if (url.includes("/comments?per_page=100&page=1")) return reply(200, Array.from({ length: 100 }, (_, i) => ({ body: "c" + i })));
    if (url.includes("/comments?per_page=100&page=2")) return reply(200, [{ body: "last" }]);
    if ((init.method ?? "GET") === "DELETE") return reply(404, { message: "Label does not exist" });
    return reply(200, {});
  };
  const client = createGitHubClient({ token: "t", repository: "o/r", fetchImpl });
  assert.deepEqual((await client.listOpenPullRequests()).map((p) => p.number), [1, 2]);
  assert.equal((await client.listComments(1)).length, 101);
  assert.equal(await client.removeLabel(1, "ci:admitted"), false);
  await client.convertToDraft("PR_1");
  assert.match(requests.at(-1)[2], /convertPullRequestToDraft/);
  assert.ok(requests.some((r) => r[1].includes("/issues/1/labels/ci%3Aadmitted")));
});

test("docs name the workflow as the automatic backstop for CI's conflict-draft duty", () => {
  assert.match(read("docs/agents/maintainer/ci.md"), /conflict-draft\.yml[\s\S]*automatic backstop for CI's conflict-draft duty/);
  assert.match(read("docs/ci.md"), /conflict-draft\.yml[\s\S]*automatic backstop for CI's conflict-draft duty/);
});
