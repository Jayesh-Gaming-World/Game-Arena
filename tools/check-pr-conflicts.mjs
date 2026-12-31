#!/usr/bin/env node
import { pathToFileURL } from "node:url";

export const LABEL = "conflict-with-main";
export const COLOR = "D73A4A";
const RETRIES = [2000, 4000, 8000, 8000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// GitHub messages are untrusted. Keep Actions annotations on a single line
// and never include credentials in diagnostics.
export function safeError(error) {
  return String(error?.message ?? error ?? "unknown error")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, "[redacted]")
    .replace(/[\r\n\x00-\x1f\x7f]/g, " ")
    .replace(/%/g, "%25").slice(0, 300);
}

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
  const fields = "id number state isDraft baseRefName headRefOid mergeable labels(first: 100) { nodes { name } }";
  async function graphql(query, variables) {
    const result = await request("POST", "/graphql", { query, variables });
    if (result.errors?.length || !result.data) {
      const detail = (result.errors ?? []).map(e => safeError(e.message)).join(" | ");
      throw new Error("GitHub GraphQL request failed" + (detail ? ": " + detail : ""));
    }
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
    async convertToDraft(id) {
      if (!id) throw new Error("PR node ID required");
      const data = await graphql(`mutation($id:ID!) {
        convertPullRequestToDraft(input:{pullRequestId:$id}) { pullRequest { id isDraft } }
      }`, { id });
      if (data.convertPullRequestToDraft?.pullRequest?.isDraft !== true)
        throw new Error("GitHub did not confirm draft conversion");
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

export async function reconcile({ client, expectedSha, wait = sleep, delays = RETRIES, log = console.log, warn = console.warn }) {
  if (!expectedSha) throw new Error("Expected main SHA required");
  const result = { sha: expectedSha, added: 0, removed: 0, drafted: 0, unchanged: 0, unknown: 0, warnings: 0, stale: false };
  function warning(number, operation, error) {
    result.warnings++;
    warn(`::warning::PR #${number} ${operation} failed: ${safeError(error)}`);
  }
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
      try {
        let pr = listed;
        let action = labelAction(pr);
        for (const delay of delays) {
          if (action !== "unknown") break;
          await wait(delay);
          pr = await client.getPr(listed.number);
          action = pr ? labelAction(pr) : "skip";
        }
        // Re-read before changing anything because the head, base or state may move.
        if (action === "add" || action === "remove" || (pr?.mergeable === "CONFLICTING" && pr.isDraft === false)) {
          pr = await client.getPr(listed.number);
          action = pr ? labelAction(pr) : "skip";
        }
        if (action === "add" || action === "remove" ||
            (pr?.mergeable === "CONFLICTING" && pr.isDraft === false && action === "none")) {
          if (!await current()) return result;
        }
        if (action === "add") {
          try {
            if (!labelReady) { await client.ensureLabel(); labelReady = true; }
            if (!await current()) return result;
            await client.add(listed.number);
            result.added++;
          } catch (error) { warning(listed.number, "label add", error); }
        } else if (action === "remove") {
          try { await client.remove(listed.number); result.removed++; }
          catch (error) { warning(listed.number, "label removal", error); }
        } else if (action === "unknown") result.unknown++;
        else result.unchanged++;
        if ((action === "add" || action === "none") && pr?.mergeable === "CONFLICTING" && pr.isDraft === false) {
          try {
            const latest = await client.getPr(listed.number);
            if (latest?.state === "OPEN" && latest.baseRefName === "main" &&
                latest.mergeable === "CONFLICTING" && latest.isDraft === false &&
                latest.headRefOid === pr.headRefOid && await current()) {
              await client.convertToDraft(latest.id);
              result.drafted++;
              log(`#${listed.number}: converted to draft`);
            }
          } catch (error) { warning(listed.number, "draft conversion", error); }
        }
        log(`#${listed.number}: ${action}`);
      } catch (error) {
        warning(listed.number, "scan", error);
      }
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
