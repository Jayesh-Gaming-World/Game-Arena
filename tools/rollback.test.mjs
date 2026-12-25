import test from "node:test";
import assert from "node:assert/strict";
import { rollback } from "./rollback.mjs";

function fixture() {
  const env = {
    GITHUB_REPOSITORY: "vsundramurthy/Mini-Basketball", GITHUB_REF: "refs/heads/main",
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

test("validates the previous build then verifies restored traffic", async () => {
  const f = fixture();
  await rollback(f.env, f.deps);
  assert.deepEqual(f.posts, ["/v1/projects/prj_example/rollback/dpl_prior"]);
  assert.deepEqual(f.checks, ["old.vercel.app", "game-arena-venkat.vercel.app"]);
});

for (const [reason, modify] of Object.entries({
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
