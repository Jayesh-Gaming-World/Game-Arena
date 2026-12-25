import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const sites = {
  "Jayesh-Gaming-World/Game-Arena": "game-arena-live.vercel.app",
  "vsundramurthy/Mini-Basketball": "game-arena-venkat.vercel.app",
};

async function api(path, method = "GET") {
  const url = new URL(path, "https://api.vercel.com");
  url.searchParams.set("teamId", process.env.VERCEL_TEAM_ID);
  const response = await fetch(url, {
    method, redirect: "error", signal: AbortSignal.timeout(15000),
    headers: {Authorization: "Bearer " + process.env.VERCEL_ROLLBACK_TOKEN},
  });
  if (!response.ok) throw Error("Vercel " + method + " returned " + response.status);
  if (method === "GET") return response.json();
}

async function version(host) {
  const response = await fetch("https://" + host + "/api/version", {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  assert.ok(response.ok, "Version endpoint unavailable");
  return response.json();
}

async function smoke(host, revision) {
  // Never expose deployment credentials to Chromium or the app.
  const { PATH, HOME, NODE_PATH, TMPDIR } = process.env;
  await promisify(execFile)(process.execPath, ["tools/lobby-smoke.mjs", "https://" + host + "/", revision],
    {env: {PATH, HOME, NODE_PATH, TMPDIR}, timeout: 65000});
}

export async function rollback(env, {request = api, read = version, check = smoke, wait = delay} = {}) {
  const host = sites[env.GITHUB_REPOSITORY];
  const project = env.VERCEL_PROJECT_ID;
  const revision = env.GITHUB_SHA;
  assert.ok(host && env.GITHUB_REF === "refs/heads/main" && env.GITHUB_EVENT_NAME === "push");
  assert.ok(env.FAILED_BUILD && /^[a-f0-9]{40}$/.test(revision));
  assert.ok(env.VERCEL_ROLLBACK_TOKEN && /^prj_[a-zA-Z0-9]+$/.test(project) &&
    /^team_[a-zA-Z0-9]+$/.test(env.VERCEL_TEAM_ID), "Configure rollback credentials for this repository");

  async function alias() {
    const result = await request("/v4/aliases/" + host + "?projectId=" + project);
    assert.equal(result.projectId, project);
    assert.match(result.deploymentId, /^dpl_[a-zA-Z0-9]+$/);
    return result.deploymentId;
  }
  async function confirmFailed(id) {
    const build = await read(host);
    assert.equal(build.revision, revision);
    assert.equal(encodeURIComponent(build.id), env.FAILED_BUILD);
    assert.equal(await alias(), id, "Alias changed during verification");
  }

  const current = await alias();
  await confirmFailed(current);
  const live = await request("/v13/deployments/" + current);
  assert.equal(live.projectId, project);
  assert.equal(live.meta?.githubCommitSha, revision);
  assert.equal(live.target, "production");
  const {deployments} = await request("/v7/deployments?projectId=" + project +
    "&target=production&state=READY&rollbackCandidate=true&limit=20");
  const previous = deployments.filter(d => d.uid !== current && d.created < live.createdAt &&
    d.target === "production" && d.meta?.githubCommitRef === "main" && d.meta.githubCommitSha !== revision)
    .sort((a,b) => b.created - a.created)[0];
  assert.ok(previous, "No previous eligible production deployment");
  assert.match(previous.uid, /^dpl_[a-zA-Z0-9]+$/);
  assert.match(previous.url, /^[a-z0-9-]+\.vercel\.app$/);
  const priorSha = previous.meta.githubCommitSha;
  assert.match(priorSha, /^[a-f0-9]{40}$/);
  const prior = await read(previous.url);
  assert.ok(prior.revision === priorSha && prior.id && prior.protocol === (await read(host)).protocol);
  await check(previous.url, priorSha);
  await confirmFailed(current);
  console.log("Rolling back", host, current, "to", previous.uid);
  await request("/v1/projects/" + project + "/rollback/" + previous.uid, "POST");
  console.warn("::warning::Rollback requested. Promote a verified fix to resume Vercel domain auto-assignment.");
  for (let i = 0; i < 24; i++) {
    await wait(5000);
    const active = await alias();
    if (active === previous.uid) {
      const restored = await read(host);
      if (restored.id !== prior.id || restored.revision !== priorSha) continue;
      await check(host, priorSha);
      console.log("Restored and verified", host, priorSha);
      return;
    }
    assert.equal(active, current, "Different release promoted during rollback");
  }
  throw Error("Rollback was not verified. Check Vercel before taking further action.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await rollback(process.env);
