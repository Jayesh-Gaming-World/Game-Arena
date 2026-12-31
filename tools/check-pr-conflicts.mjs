#!/usr/bin/env node
import { pathToFileURL } from "node:url";

export const LABEL = "conflict-with-main";
export const COLOR = "D73A4A";
const RETRIES = [2000, 4000, 8000, 8000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function labelAction(pr) {
  if (pr.state !== "OPEN" || pr.baseRefName !== "main") return "skip";
  const present = pr.labels?.nodes?.some((label) => label.name === LABEL);
  if (pr.mergeable === "CONFLICTING") return present ? "none" : "add";
  if (pr.mergeable === "MERGEABLE") return present ? "remove" : "none";
  return "unknown";
}

export function createClient({ repository, token, fetchImpl = fetch }) {
  const [owner, repo, extra] = String(repository ?? "").split("/");
  if (!owner || !repo || extra || !token) throw new Error("Repository and token required");
  const root = `/repos/${owner}/${repo}`;
  async function request(method, path, body) {
    const res = await fetchImpl(`https://api.github.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "game-arena-conflict-label",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const err = new Error(`${method} ${path} failed: HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.text();
    return data ? JSON.parse(data) : null;
  }
  const fields = "number state baseRefName headRefOid mergeable labels(first: 100) { nodes { name } }";
  async function graphql(query, variables) {
    const result = await request("POST", "/graphql", { query, variables });
    if (result.errors?.length || !result.data) throw new Error("GitHub GraphQL request failed");
    return result.data;
  }
  return {
    async mainSha() { return (await request("GET", `${root}/commits/main`)).sha; },
    async listPage(cursor) {
      const data = await graphql(`query($owner:String!, $repo:String!, $cursor:String) {
        repository(owner:$owner, name:$repo) {
          pullRequests(states:OPEN, baseRefName:"main", first:100, after:$cursor) {
            pageInfo { hasNextPage endCursor } nodes { ${fields} }
          }
        }
      }`, { owner, repo, cursor });
      return data.repository.pullRequests;
    },
    async getPr(number) {
      const data = await graphql(`query($owner:String!, $repo:String!, $number:Int!) {
        repository(owner:$owner, name:$repo) { pullRequest(number:$number) { ${fields} } }
      }`, { owner, repo, number });
      return data.repository.pullRequest;
    },
    async ensureLabel() {
      let label;
      try { label = await request("GET", `${root}/labels/${LABEL}`); }
      catch (err) {
        if (err.status !== 404) throw err;
        try {
          await request("POST", `${root}/labels`, { name: LABEL, color: COLOR, description: "PR conflicts with main" });
          return;
        } catch (createError) {
          if (createError.status !== 422) throw createError;
          label = await request("GET", `${root}/labels/${LABEL}`);
        }
      }
      if (label.color?.toUpperCase() !== COLOR) await request("PATCH", `${root}/labels/${LABEL}`, { color: COLOR });
    },
    async add(number) { await request("POST", `${root}/issues/${number}/labels`, { labels: [LABEL] }); },
    async remove(number) {
      try { await request("DELETE", `${root}/issues/${number}/labels/${LABEL}`); }
      catch (err) { if (err.status !== 404) throw err; }
    },
  };
}

export async function reconcile({ client, expectedSha, wait = sleep, delays = RETRIES, log = console.log }) {
  if (!expectedSha) throw new Error("Expected main SHA required");
  const result = { sha: expectedSha, added: 0, removed: 0, unchanged: 0, unknown: 0, stale: false };
  async function current() {
    if (await client.mainSha() === expectedSha) return true;
    result.stale = true;
    log(`Main advanced beyond ${expectedSha}; stopping stale scan`);
    return false;
  }
  if (!await current()) return result;
  log(`Scanning open PRs targeting main at ${expectedSha}`);
  let cursor = null;
  let labelReady = false;
  do {
    if (!await current()) return result;
    const page = await client.listPage(cursor);
    for (const listed of page.nodes) {
      let pr = listed;
      let action = labelAction(pr);
      for (const delay of delays) {
        if (action !== "unknown") break;
        await wait(delay);
        pr = await client.getPr(listed.number);
        action = pr ? labelAction(pr) : "skip";
      }
      // Re-read before changing a label because the head or base may have changed.
      if (action === "add" || action === "remove") {
        pr = await client.getPr(listed.number);
        action = pr ? labelAction(pr) : "skip";
      }
      if (action === "add" || action === "remove") {
        if (!await current()) return result;
      }
      if (action === "add") {
        if (!labelReady) { await client.ensureLabel(); labelReady = true; }
        if (!await current()) return result;
        await client.add(listed.number);
        result.added++;
      } else if (action === "remove") {
        await client.remove(listed.number);
        result.removed++;
      } else if (action === "unknown") result.unknown++;
      else result.unchanged++;
      log(`#${listed.number}: ${action}`);
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  log(`Conflict label scan: ${JSON.stringify(result)}`);
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const client = createClient({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  await reconcile({ client, expectedSha: process.env.GITHUB_SHA });
}
