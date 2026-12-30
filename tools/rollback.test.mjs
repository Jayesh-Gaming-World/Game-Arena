import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rollback } from "./rollback.mjs";

const upstream = "Jayesh-Gaming-World/Game-Arena";
const fork = "vsundramurthy/Game-Arena";
const sites = new Map([
  [upstream, "game-arena-live.vercel.app"],
  [fork, "game-arena-venkat.vercel.app"],
]);

function fixture(repository = fork) {
  const env = {
    GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "push", GITHUB_SHA: "a".repeat(40), FAILED_BUILD: "bad",
    VERCEL_TEAM_ID: "team_example", VERCEL_PROJECT_ID: "prj_example", VERCEL_ROLLBACK_TOKEN: "fake",
  };
  const candidate = {uid: "dpl_prior", url: "old.vercel.app", created: 1, target: "production",
    meta: {githubCommitRef: "main", githubCommitSha: "b".repeat(40)}};
  const state = {alias: "dpl_bad", posts: [], checks: [], candidate, env};
  const deps = {
    async request(path, method) {
      if (method === "POST") {
        state.posts.push(path);
        state.alias = candidate.uid;
        return;
      }
      if (path.startsWith("/v4/aliases/")) return {projectId: "prj_example", deploymentId: state.alias};
      if (path.startsWith("/v13/")) return {projectId: "prj_example", target: "production",
        createdAt: 2, meta: {githubCommitSha: env.GITHUB_SHA}};
      assert.match(path, /rollbackCandidate=true/);
      return {deployments: [candidate]};
    },
    async read(host) {
      return host === candidate.url || state.alias === candidate.uid
        ? {revision: candidate.meta.githubCommitSha, id: "good", protocol: 1}
        : {revision: env.GITHUB_SHA, id: "bad", protocol: 1};
    },
    async check(host) { state.checks.push(host); },
    async wait() {},
  };
  return {...state, deps, changeAlias() { state.alias = "dpl_new"; }};
}

test("the lobby browser job includes both production repositories on main", () => {
  const workflow = readFileSync(new URL("../.github/workflows/browser-tests.yml", import.meta.url), "utf8");
  // Feedback #371: the browser job runs in browser-tests.yml. Its production
  // alias step runs only when the tested revision is main itself.
  const gate = workflow.match(/\n  browser:\n(?:\s*#[^\n]*\n)*\s+if: >-([\s\S]*?)\n    (?:needs:|runs-on:)/)?.[1];
  assert.ok(gate, "Missing browser job condition");
  const repos = [...gate.matchAll(/github\.repository == '([^']+)'/g)].map(match => match[1]);
  const smokeStart = workflow.indexOf("      - name: Check the deployed production alias");
  const smokeEnd = workflow.indexOf("      - name: Notify grok-bot of CI failure", smokeStart);
  assert.ok(smokeStart >= 0 && smokeEnd > smokeStart);
  const smoke = workflow.slice(smokeStart, smokeEnd);
  assert.match(smoke, /if: needs\.resolve-ref\.outputs\.is_main == 'true'/);
  assert.deepEqual(repos.sort(), [...sites.keys()].sort());
  const selector = `github.repository == '${upstream}' && 'https://${sites.get(upstream)}/' || 'https://${sites.get(fork)}/'`;
  const site = workflow.split("\n").find(line => line.trim().startsWith("SITE:"));
  assert.ok(site?.includes(selector), "The main-branch smoke test must target the matching site");
});

for (const [repository, host] of sites) {
  test("validates the previous build and checks the restored alias for " + repository, async () => {
    const f = fixture(repository);
    await rollback(f.env, f.deps);
    assert.deepEqual(f.posts, ["/v1/projects/prj_example/rollback/dpl_prior"]);
    assert.deepEqual(f.checks, ["old.vercel.app", host]);
  });
}

for (const [reason, modify] of Object.entries({
  "wrong repository on the same account": f => f.env.GITHUB_REPOSITORY = "vsundramurthy/Game-Arena-Archive",
  "non-main branch": f => f.env.GITHUB_REF = "refs/heads/feature",
  "manual run": f => f.env.GITHUB_EVENT_NAME = "workflow_dispatch",
  "unlisted fork": f => f.env.GITHUB_REPOSITORY = "another-owner/Game-Arena",
  "PR run": f => f.env.GITHUB_EVENT_NAME = "pull_request",
  "wrong project": f => f.env.VERCEL_PROJECT_ID = "prj_wrong",
  "missing token": f => f.env.VERCEL_ROLLBACK_TOKEN = "",
  "missing failure signal": f => f.env.FAILED_BUILD = "",
  "redeployed build": f => f.env.FAILED_BUILD = "different",
  "newer deployment": f => f.candidate.created = 3,
  "preview": f => f.candidate.target = "preview",
  "failed prior probe": f => f.deps.check = async () => { throw Error("unhealthy"); },
  "alias race": f => f.deps.check = f.changeAlias,
})) {
  test("blocks rollback for " + reason, async () => {
    const f = fixture();
    modify(f);
    await assert.rejects(rollback(f.env, f.deps));
    assert.deepEqual(f.posts, []);
  });
}
