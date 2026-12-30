#!/usr/bin/env node
// Conflict-draft backstop: on every push to main (and on manual runs), turn every
// open non-draft pull request that conflicts with main back to draft, remove
// ci:admitted if it holds a slot, cancel unfinished pull request runs for that
// head, and post one ci-conflict note per head.
//
// This is the automatic backstop for the CI Agent's conflict-draft duty. It uses
// only the workflow GITHUB_TOKEN, pushes nothing and dispatches no workflow, so
// it starts no other CI.
//
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node tools/conflict-draft.mjs
//
// Choices:
// - Only open non-draft pull requests are considered. Drafts are already where
//   the duty wants a conflicting PR to be.
// - mergeable is read through GraphQL and retried while UNKNOWN (waits of
//   2 s, 4 s, 8 s and 8 s, so 5 reads). A PR still UNKNOWN after that is logged
//   and left alone; the next push to main checks it again.
// - If a note for the current head already exists but the PR is non-draft again
//   (for example it was marked ready without merging main), the PR is still
//   converted to draft and ci:admitted is still removed, but the note is not
//   posted again. One note per head, and a conflicting PR never stays ready.
// - Events caused by GITHUB_TOKEN do not retrigger other workflows, so after
//   drafting, unfinished pull_request runs for that head are cancelled directly.
//   Runs from push, schedule and workflow_dispatch (including main) are kept.
// - The note is addressed to the Build Agent for the
//   Lifecycle-Owner parsed from the PR body, and falls back to the PR author
//   when the body has no valid Lifecycle-Owner line.
// - One PR failing does not stop the others; the job fails at the end if any did.

import { pathToFileURL, fileURLToPath } from "node:url";
import { parseLifecycleOwner } from "./approved_contributor_gate.mjs";
import { loadRegistry } from "./pr-owner-labels.mjs";

export const ADMITTED_LABEL = "ci:admitted";
export const ACTIVE_RUN_STATUSES = ["queued", "in_progress", "pending", "waiting", "requested"];
export const UNKNOWN_RETRY_DELAYS_MS = [2000, 4000, 8000, 8000];
export const READY_ANYTIME_LINE =
  "You can mark this ready as soon as your fix is pushed; you don't need to wait for a ci-green note. The review-knowledge check is optional.";

export function conflictMarker(headSha) {
  return `<!-- ci-conflict:${headSha} -->`;
}

export function hasConflictNote(comments, headSha) {
  const marker = conflictMarker(headSha);
  return (comments ?? []).some((c) => String(c?.body ?? "").includes(marker));
}

/** Lifecycle-Owner from the PR body, or the PR author when there is none. */
export function resolveOwner(body, authorLogin) {
  const owner = parseLifecycleOwner(body);
  if (owner.valid) return { login: owner.login, actor: owner.actor, source: "lifecycle-owner" };
  return { login: String(authorLogin ?? "").trim(), actor: "", source: "author" };
}

export function loadOwnerRegistry() {
  const registry = loadRegistry(fileURLToPath(new URL("../docs/agents/owners.yml", import.meta.url)));
  if (!registry.ok) throw new Error("Invalid docs/agents/owners.yml: " + registry.errors.join("; "));
  return registry.owners;
}

export function buildConflictNote({ headSha, owner, owners }) {
  let who;
  if (owner.source === "lifecycle-owner") {
    const key = String(owner.login).toLowerCase() + "/" + String(owner.actor).toLowerCase();
    const entry = (owners ?? loadOwnerRegistry()).get(key);
    const agent = typeof entry?.build_agent === "string" ? entry.build_agent.trim() : "";
    // All maintainer and contributor pull requests are built by a Build Agent.
    // The registry no longer lists contributors, so address the role by default.
    const addressee = agent || "Build Agent";
    who = `${addressee} (Lifecycle-Owner: ${owner.login} (${owner.actor}))`;
  } else {
    who = `@${owner.login} (PR author)`;
  }
  return [
    conflictMarker(headSha),
    `To ${who}: this PR conflicts with main, so it was converted to draft. Please claim \`address_ci_failures\`, merge latest main into this branch (normal merge, no rebase, no force-push), resolve the conflicts, re-run the relevant checks locally, push, and mark the PR ready.`,
    "",
    READY_ANYTIME_LINE,
    "",
  ].join("\n");
}

/**
 * Decide what to do with one open PR.
 * pr: { isDraft, mergeable, labels: string[], noteExists }
 */
export function planAction(pr) {
  if (pr.isDraft) return { act: false, reason: "draft" };
  if (pr.mergeable !== "CONFLICTING") return { act: false, reason: String(pr.mergeable ?? "UNKNOWN").toLowerCase() };
  return {
    act: true,
    convertToDraft: true,
    removeAdmitted: (pr.labels ?? []).includes(ADMITTED_LABEL),
    postNote: !pr.noteExists,
    reason: pr.noteExists ? "conflicting, note for this head already exists" : "conflicting",
  };
}

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Read mergeable until it is known, retrying UNKNOWN with the given delays. */
export async function readMergeableWithRetry(read, { delays = UNKNOWN_RETRY_DELAYS_MS, sleep = sleepDefault } = {}) {
  let state = await read();
  let attempts = 1;
  for (const delay of delays) {
    if (state !== "UNKNOWN" && state != null) break;
    await sleep(delay);
    state = await read();
    attempts += 1;
  }
  return { mergeable: state ?? "UNKNOWN", attempts };
}

const PR_FIELDS = `
  id number isDraft mergeable body
  headRefOid
  author { login }
  labels(first: 100) { nodes { name } }
`;

export function createGitHubClient({ token, repository, fetchImpl = fetch, apiBase = "https://api.github.com" }) {
  const [owner, repo] = String(repository ?? "").split("/");
  if (!token) throw new Error("GITHUB_TOKEN is required");
  if (!owner || !repo) throw new Error("GITHUB_REPOSITORY must be owner/repo");
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "user-agent": "game-arena-conflict-draft",
  };

  async function rest(method, path) {
    const res = await fetchImpl(`${apiBase}${path}`, { method, headers });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`${method} ${path} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  }

  async function graphql(query, variables) {
    const res = await fetchImpl(`${apiBase}/graphql`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    if (!res.ok || json.errors) {
      throw new Error(`GraphQL failed: HTTP ${res.status} ${JSON.stringify(json.errors ?? "").slice(0, 300)}`);
    }
    return json.data;
  }

  return {
    async listOpenPullRequests() {
      const out = [];
      let cursor = null;
      do {
        const data = await graphql(
          `query($owner: String!, $repo: String!, $cursor: String) {
            repository(owner: $owner, name: $repo) {
              pullRequests(states: OPEN, first: 100, after: $cursor) {
                pageInfo { hasNextPage endCursor }
                nodes { ${PR_FIELDS} }
              }
            }
          }`,
          { owner, repo, cursor },
        );
        const page = data.repository.pullRequests;
        out.push(...page.nodes);
        cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (cursor);
      return out;
    },
    async getPullRequest(number) {
      const data = await graphql(
        `query($owner: String!, $repo: String!, $number: Int!) {
          repository(owner: $owner, name: $repo) { pullRequest(number: $number) { ${PR_FIELDS} } }
        }`,
        { owner, repo, number },
      );
      return data.repository.pullRequest;
    },
    async listComments(number) {
      const out = [];
      for (let page = 1; ; page += 1) {
        const batch = await rest("GET", `/repos/${owner}/${repo}/issues/${number}/comments?per_page=100&page=${page}`);
        out.push(...batch);
        if (batch.length < 100) return out;
      }
    },
    async convertToDraft(id) {
      await graphql(
        `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
        { id },
      );
    },
    async removeLabel(number, label) {
      try {
        await rest("DELETE", `/repos/${owner}/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`);
        return true;
      } catch (err) {
        if (err.status === 404) return false; // already removed
        throw err;
      }
    },
    async listWorkflowRuns(headSha) {
      if (!headSha) throw new Error("head SHA is required to list workflow runs");
      const runs = new Map();
      for (const status of ACTIVE_RUN_STATUSES) {
        for (let page = 1; ; page += 1) {
          const query = new URLSearchParams({ head_sha: headSha, status, per_page: "100", page: String(page) });
          const data = await rest("GET", `/repos/${owner}/${repo}/actions/runs?${query}`);
          const batch = data?.workflow_runs;
          if (!Array.isArray(batch)) throw new Error("GitHub returned no workflow_runs list");
          for (const item of batch) if (!runs.has(item.id)) runs.set(item.id, item);
          if (batch.length < 100) break;
        }
      }
      return [...runs.values()];
    },
    async cancelWorkflowRun(id) {
      try {
        await rest("POST", `/repos/${owner}/${repo}/actions/runs/${encodeURIComponent(id)}/cancel`);
        return true;
      } catch (err) {
        if (err.status === 409) {
          // The run may have finished between listing and cancelling.
          const current = await rest("GET", `/repos/${owner}/${repo}/actions/runs/${encodeURIComponent(id)}`);
          if (current?.status === "completed") return false;
        }
        throw err;
      }
    },
    async postComment(number, body) {
      const res = await fetchImpl(`${apiBase}/repos/${owner}/${repo}/issues/${number}/comments`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) throw new Error(`posting comment on #${number} failed: HTTP ${res.status}`);
    },
  };
}

const labelNames = (pr) => (pr?.labels?.nodes ?? []).map((l) => l.name);

export async function runConflictDraft({ client, log = console.log, sleep = sleepDefault, delays = UNKNOWN_RETRY_DELAYS_MS, owners, currentRunId = process.env.GITHUB_RUN_ID }) {
  // Read the registry before changing any PR, so a bad registry drafts nothing.
  owners ??= loadOwnerRegistry();
  const open = await client.listOpenPullRequests();
  const candidates = open.filter((pr) => !pr.isDraft);
  const summary = { open: open.length, nonDraft: candidates.length, drafted: [], skipped: [], unknown: [], failed: [] };
  log(`Open PRs: ${open.length}; open non-draft PRs: ${candidates.length}`);

  for (const listed of candidates) {
    const n = listed.number;
    try {
      const { mergeable, attempts } = await readMergeableWithRetry(
        async () => (await client.getPullRequest(n)).mergeable,
        { delays, sleep },
      );
      if (mergeable !== "CONFLICTING") {
        if (mergeable === "UNKNOWN") {
          summary.unknown.push(n);
          log(`#${n}: mergeable still UNKNOWN after ${attempts} reads; left alone`);
        } else {
          summary.skipped.push(n);
          log(`#${n}: ${mergeable}; left alone`);
        }
        continue;
      }
      // Re-read right before acting: the PR may have been pushed, drafted or closed meanwhile.
      const pr = await client.getPullRequest(n);
      if (pr.isDraft || pr.mergeable !== "CONFLICTING") {
        summary.skipped.push(n);
        log(`#${n}: changed before acting (draft=${pr.isDraft}, mergeable=${pr.mergeable}); left alone`);
        continue;
      }
      const headSha = pr.headRefOid;
      const noteExists = hasConflictNote(await client.listComments(n), headSha);
      const plan = planAction({ isDraft: pr.isDraft, mergeable: pr.mergeable, labels: labelNames(pr), noteExists });
      if (!plan.act) {
        summary.skipped.push(n);
        continue;
      }
      await client.convertToDraft(pr.id);
      // Once drafted, the next pass skips this PR, so attempt every remaining
      // step even if one fails, and report the failures at the end.
      const errors = [];
      let removed = false;
      let removeFailed = false;
      if (plan.removeAdmitted) {
        try { removed = await client.removeLabel(n, ADMITTED_LABEL); }
        catch (err) { removeFailed = true; errors.push(err?.message ?? String(err)); }
      }
      const cancelled = [];
      try {
        const runs = await client.listWorkflowRuns(headSha);
        const seen = new Set();
        for (const run of runs) {
          if (seen.has(run.id)) continue;
          seen.add(run.id);
          if (!headSha || run.head_sha !== headSha || !ACTIVE_RUN_STATUSES.includes(run.status)) continue;
          // Only pull request runs: never cancel push, schedule or manual runs,
          // which include every run on main.
          if (run.event !== "pull_request") continue;
          if (currentRunId != null && String(run.id) === String(currentRunId)) continue;
          // Fork runs can have an empty pull_requests list; use the head SHA then.
          const linked = Array.isArray(run.pull_requests) ? run.pull_requests : [];
          if (linked.length && !linked.some((p) => p.number === n)) continue;
          try {
            if (await client.cancelWorkflowRun(run.id)) cancelled.push(run.id);
          } catch (err) { errors.push(err?.message ?? String(err)); }
        }
      } catch (err) { errors.push(err?.message ?? String(err)); }
      let posted = false;
      let noteFailed = false;
      if (plan.postNote) {
        try {
          // Check again just before posting so a note CI posted meanwhile is not duplicated.
          if (!hasConflictNote(await client.listComments(n), headSha)) {
            const owner = resolveOwner(pr.body, pr.author?.login);
            await client.postComment(n, buildConflictNote({ headSha, owner, owners }));
            posted = true;
          }
        } catch (err) {
          noteFailed = true;
          errors.push(err?.message ?? String(err));
        }
      }
      const labelState = !plan.removeAdmitted ? "not present" : removed ? "removed" : removeFailed ? "removal failed" : "already gone";
      const noteState = posted ? "posted" : noteFailed ? "failed" : "already existed for this head";
      log(`#${n}: CONFLICTING at ${headSha.slice(0, 7)}; converted to draft; ci:admitted ${labelState}; cancelled runs ${cancelled.length} [${cancelled.join(", ")}]; note ${noteState}`);
      if (errors.length) throw new Error(errors.join("; "));
      summary.drafted.push(n);
    } catch (err) {
      summary.failed.push(n);
      log(`#${n}: error: ${err?.message ?? err}`);
    }
  }

  log(
    `Summary: ${summary.nonDraft} non-draft of ${summary.open} open; drafted ${summary.drafted.length} [${summary.drafted.join(", ")}]; ` +
      `not conflicting ${summary.skipped.length}; still unknown ${summary.unknown.length} [${summary.unknown.join(", ")}]; failed ${summary.failed.length} [${summary.failed.join(", ")}]`,
  );
  return summary;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const client = createGitHubClient({ token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
  const summary = await runConflictDraft({ client });
  if (summary.failed.length) process.exitCode = 1;
}
