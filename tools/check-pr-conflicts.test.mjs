import test from "node:test";
import assert from "node:assert/strict";
import { COLOR, LABEL, createClient, labelAction, reconcile, safeError } from "./check-pr-conflicts.mjs";

const pr = (number, mergeable, labeled = false, extra = {}) => ({
  id: `id-${number}`, number, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: "head",
  mergeable, labels: { nodes: labeled ? [{ name: LABEL }] : [] }, ...extra,
});

function fixture(pages, overrides = {}) {
  const calls = [];
  const all = pages.flat();
  const client = {
    async mainSha() { return "main-sha"; },
    async listPage(cursor) {
      const i = cursor === null ? 0 : Number(cursor);
      return { nodes: pages[i], pageInfo: { hasNextPage: i + 1 < pages.length, endCursor: String(i + 1) } };
    },
    async getPr(n) { return all.find(p => p.number === n); },
    async ensureLabel() { calls.push("ensure"); },
    async convertToDraft(id) { calls.push(["draft", id]); },
    async add(n) { calls.push(["add", n]); },
    async remove(n) { calls.push(["remove", n]); },
    ...overrides,
  };
  return { client, calls };
}
const run = client => reconcile({ client, expectedSha: "main-sha", delays: [0, 0], wait: async () => {}, log: () => {} });

test("only open main PRs receive labels based on confirmed mergeability", () => {
  assert.equal(labelAction(pr(1, "CONFLICTING")), "add");
  assert.equal(labelAction(pr(1, "CONFLICTING", true)), "none");
  assert.equal(labelAction(pr(1, "MERGEABLE", true)), "remove");
  assert.equal(labelAction(pr(1, "MERGEABLE")), "none");
  assert.equal(labelAction(pr(1, "UNKNOWN", true)), "unknown");
  assert.equal(labelAction(pr(1, "CONFLICTING", false, { baseRefName: "other" })), "skip");
  assert.equal(labelAction(pr(1, "MERGEABLE", true, { state: "CLOSED" })), "skip");
});

test("paginates, adds once, removes stale labels and preserves unknowns", async () => {
  const { client, calls } = fixture([[pr(1, "CONFLICTING"), pr(2, "MERGEABLE", true)],
    [pr(3, "CONFLICTING"), pr(4, "UNKNOWN", true), pr(5, "MERGEABLE")]]);
  const result = await run(client);
  assert.deepEqual(calls, ["ensure", ["add", 1], ["draft", "id-1"], ["remove", 2], ["add", 3], ["draft", "id-3"]]);
  assert.deepEqual(result, { sha: "main-sha", scanned: 5, added: 2, removed: 1, drafted: 2, unchanged: 1, unknown: 1, warnings: 0, stale: false });
});

test("retries unknown and rechecks before mutation", async () => {
  let reads = 0;
  const { client, calls } = fixture([[pr(1, "UNKNOWN")]], {
    async getPr() { return pr(1, ++reads === 1 ? "CONFLICTING" : "MERGEABLE"); },
  });
  const result = await run(client);
  assert.equal(reads, 2);
  assert.deepEqual(calls, []);
  assert.equal(result.unchanged, 1);
});

test("stops when main advances, including during label creation", async () => {
  let sha = "main-sha";
  const { client, calls } = fixture([[pr(1, "CONFLICTING")]], {
    async mainSha() { return sha; },
    async ensureLabel() { calls.push("ensure"); sha = "new-sha"; },
  });
  assert.equal((await run(client)).stale, true);
  assert.deepEqual(calls, ["ensure"]);
});

test("does not write when the scan starts stale", async () => {
  const { client, calls } = fixture([[pr(1, "CONFLICTING")]], { async mainSha() { return "new-sha"; } });
  assert.equal((await run(client)).stale, true);
  assert.deepEqual(calls, []);
});

test("does not remove a label if the PR changed base before the write", async () => {
  const { client, calls } = fixture([[pr(1, "MERGEABLE", true)]], {
    async getPr() { return pr(1, "MERGEABLE", true, { baseRefName: "release" }); },
  });
  await run(client);
  assert.deepEqual(calls, []);
});

test("requires explicit SHA", async () => {
  await assert.rejects(reconcile({ client: {}, expectedSha: "" }), /SHA/);
});

test("a failed label warns and still attempts draft and later PRs", async () => {
  const logs = [];
  const { client, calls } = fixture([[pr(1, "CONFLICTING"), pr(2, "CONFLICTING")]], {
    async add(n) {
      calls.push(["add", n]);
      if (n === 1) throw new Error("label denied");
    },
  });
  const result = await reconcile({ client, expectedSha: "main-sha", delays: [], log: () => {}, warn: line => logs.push(line) });
  assert.deepEqual(calls, ["ensure", ["add", 1], ["draft", "id-1"], ["add", 2], ["draft", "id-2"]]);
  assert.equal(result.warnings, 1);
  assert.equal(result.added, 1);
  assert.equal(result.drafted, 2);
  assert.ok(logs.some(line => line.includes("::warning::") && line.includes("#1")));
});

test("a failed draft leaves its label and does not stop later PRs", async () => {
  const logs = [];
  const { client, calls } = fixture([[pr(1, "CONFLICTING"), pr(2, "CONFLICTING")]], {
    async convertToDraft(id) {
      calls.push(["draft", id]);
      if (id === "id-1") throw new Error("draft denied");
    },
  });
  const result = await reconcile({ client, expectedSha: "main-sha", delays: [], log: () => {}, warn: line => logs.push(line) });
  assert.deepEqual(calls, ["ensure", ["add", 1], ["draft", "id-1"], ["add", 2], ["draft", "id-2"]]);
  assert.equal(result.warnings, 1);
  assert.equal(result.added, 2);
  assert.equal(result.drafted, 1);
  assert.ok(logs.some(line => line.includes("::warning::") && line.includes("#1")));
});

test("creates the red label and updates an existing color", async () => {
  for (const exists of [false, true]) {
    const calls = [];
    const client = createClient({ repository: "owner/repo", token: "test", fetchImpl: async (url, options) => {
      calls.push([options.method, JSON.parse(options.body ?? "null")]);
      if (options.method === "GET" && !exists) return { ok: false, status: 404 };
      return { ok: true, text: async () => JSON.stringify({ color: "ffffff" }) };
    }});
    await client.ensureLabel();
    assert.equal(calls[1][0], exists ? "PATCH" : "POST");
    assert.equal(calls[1][1].color, COLOR);
  }
});

test("workflow scans only canonical main after its required checks succeed", async () => {
  const { readFile } = await import("node:fs/promises");
  const { createRequire } = await import("node:module");
  const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
  const workflow = yaml.load(await readFile(new URL("../.github/workflows/lobby-smoke.yml", import.meta.url), "utf8"));
  const job = workflow.jobs["check-pr-conflicts"];
  assert.deepEqual(job.needs, ["plan", "ci-admission", "security", "game-performance", "watchdog"]);
  assert.match(job.if, /github\.event_name == 'push'/);
  assert.match(job.if, /github\.ref == 'refs\/heads\/main'/);
  for (const need of job.needs) assert.ok(job.if.includes(`needs.${need}.result == 'success'`));
  assert.equal(job.permissions.issues, "write");
  assert.equal(job.permissions["pull-requests"], "write");
  assert.ok(workflow.jobs["notify-green"].needs.includes("check-pr-conflicts"));
});

test("drafts already labeled conflicts and leaves existing drafts alone", async () => {
  const { client, calls } = fixture([[pr(1, "CONFLICTING", true), pr(2, "CONFLICTING", true, { isDraft: true })]]);
  const result = await run(client);
  assert.deepEqual(calls, [["draft", "id-1"]]);
  assert.equal(result.drafted, 1);
});

test("never drafts a changed head or a resolved conflict", async () => {
  for (const latest of [
    pr(1, "MERGEABLE", true),
    pr(1, "CONFLICTING", true, { headRefOid: "new-head" }),
    pr(1, "CONFLICTING", true, { baseRefName: "release" }),
    pr(1, "CONFLICTING", true, { isDraft: true }),
  ]) {
    let reads = 0;
    const { client, calls } = fixture([[pr(1, "CONFLICTING", true)]], {
      async getPr() { return ++reads === 1 ? pr(1, "CONFLICTING", true) : latest; },
    });
    assert.equal((await run(client)).drafted, 0);
    assert.deepEqual(calls, []);
  }
});

test("stops drafting if main advances after labeling", async () => {
  let sha = "main-sha";
  const { client, calls } = fixture([[pr(1, "CONFLICTING")]], {
    async mainSha() { return sha; },
    async add(n) { calls.push(["add", n]); sha = "new-sha"; },
  });
  const result = await run(client);
  assert.equal(result.stale, true);
  assert.equal(result.drafted, 0);
  assert.deepEqual(calls, ["ensure", ["add", 1]]);
});

test("draft mutation must be confirmed by GitHub", async () => {
  const client = createClient({ repository: "owner/repo", token: "test", fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ data: { convertPullRequestToDraft: { pullRequest: { isDraft: false } } } }),
  }) });
  await assert.rejects(client.convertToDraft("id-1"), /confirm draft/);
});

test("diagnostics redact credentials and keep annotations on one line", () => {
  const message = safeError(new Error("Bearer secret-token ghp_abc123 github_pat_abc123\nnext\rline%"));
  assert.doesNotMatch(message, /secret-token|ghp_abc123|github_pat_abc123|[\r\n]/);
  assert.match(message, /Bearer \[redacted\]/);
  assert.match(message, /%25/);
  assert.ok(safeError("x".repeat(500)).length <= 300);
});

test("GraphQL failures report sanitized details", async () => {
  const client = createClient({ repository: "owner/repo", token: "test", fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ errors: [{ message: "Forbidden Bearer secret-token\nnext" }] }),
  }) });
  await assert.rejects(client.convertToDraft("id-1"), error => {
    assert.match(error.message, /GitHub GraphQL request failed: Forbidden/);
    assert.doesNotMatch(error.message, /secret-token|[\r\n]/);
    return true;
  });
});
test("migrates legacy labels only after the replacement is present", async () => {
  const { LEGACY_LABEL } = await import("./check-pr-conflicts.mjs");
  const legacy = pr(1, "CONFLICTING", false, { labels: { nodes: [{ name: LEGACY_LABEL }] } });
  const updated = pr(1, "CONFLICTING", true, { labels: { nodes: [{ name: LEGACY_LABEL }, { name: LABEL }] } });
  let reads = 0;
  const { client, calls } = fixture([[legacy]], {
    async getPr() { return ++reads === 1 ? legacy : updated; },
    async remove(n, label) { calls.push(["remove", n, label]); },
  });
  await run(client);
  assert.deepEqual(calls, ["ensure", ["add", 1], ["remove", 1, LEGACY_LABEL], ["draft", "id-1"]]);
});

test("removes both labels from resolved conflicts", async () => {
  const { LEGACY_LABEL } = await import("./check-pr-conflicts.mjs");
  const resolved = pr(1, "MERGEABLE", true, { labels: { nodes: [{ name: LEGACY_LABEL }, { name: LABEL }] } });
  const { client, calls } = fixture([[resolved]], {
    async remove(n, label) { calls.push(["remove", n, label]); },
  });
  await run(client);
  assert.deepEqual(calls, [["remove", 1, LABEL], ["remove", 1, LEGACY_LABEL]]);
});

test("scans no more than 250 open PRs", async () => {
  const pages = [0, 100, 200].map(start => Array.from({ length: 100 }, (_, i) => pr(start + i + 1, "MERGEABLE")));
  const { client } = fixture(pages);
  const limits = [];
  const list = client.listPage;
  client.listPage = async (cursor, limit) => { limits.push(limit); return list(cursor); };
  const result = await run(client);
  assert.deepEqual(limits, [100, 100, 50]);
  assert.equal(result.unchanged, 250);
});

test("prints a readable scan summary with counts", async () => {
  const logs = [];
  const { client } = fixture([[pr(1, "CONFLICTING"), pr(2, "MERGEABLE")]]);
  const result = await reconcile({ client, expectedSha: "main-sha", delays: [], log: line => logs.push(line) });
  assert.equal(result.scanned, 2);
  assert.ok(logs.some(line => line.includes("scanned=2") && line.includes("labels_set=1") && line.includes("drafted=1")));
});

test("CLI reports a nonzero exit code for a fatal configuration error", async () => {
  const { spawnSync } = await import("node:child_process");
  const child = spawnSync(process.execPath, [new URL("./check-pr-conflicts.mjs", import.meta.url).pathname], {
    encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: "", GITHUB_TOKEN: "", GITHUB_SHA: "" },
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Conflict scan exit code: 1/);
});
