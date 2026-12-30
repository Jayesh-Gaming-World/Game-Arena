#!/usr/bin/env node
// Print the latest commit on main that changed the repository rule files.
// Usage: node tools/rules-sha.mjs           (local git, origin/main)
//        node tools/rules-sha.mjs --remote  (GitHub API; PR owner labeler)
// Fetch the latest main before running the local form.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const RULE_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "docs/agents",
  "docs/ci.md",
  "docs/pr-lifecycle-claims.md",
  "docs/review-knowledge.md",
  ".github",
];

const FULL_SHA = /^[0-9a-f]{40}$/;

export function localRulesSha({ cwd = process.cwd(), ref = "origin/main" } = {}) {
  const git = (args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (git(["rev-parse", "--is-shallow-repository"]) === "true") {
    throw new Error("This checkout is shallow. Run: git fetch --unshallow origin, or use node tools/rules-sha.mjs --remote.");
  }
  const sha = git(["log", "-1", "--format=%H", ref, "--", ...RULE_FILES]);
  if (!FULL_SHA.test(sha)) throw new Error("No commit on " + ref + " changed the rule files.");
  return sha;
}

// Read the same rules commit through the GitHub API, so the cheap workflow
// does not need to check out the full history.
export async function remoteRulesSha({
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
  repository = process.env.GITHUB_REPOSITORY || "Jayesh-Gaming-World/Game-Arena",
  fetchImpl = fetch,
  apiBase = process.env.GITHUB_API_URL || "https://api.github.com",
} = {}) {
  const [owner, name] = String(repository).split("/");
  if (!owner || !name) throw new Error("GITHUB_REPOSITORY must be owner/repo");
  const headers = { accept: "application/vnd.github+json", "user-agent": "game-arena-rules-sha" };
  if (token) headers.authorization = "Bearer " + token;

  async function request(url, body) {
    const res = await fetchImpl(url, {
      method: body ? "POST" : "GET",
      headers: body ? { ...headers, "content-type": "application/json" } : headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error("Reading the rules commit failed: HTTP " + res.status);
    return res.json();
  }

  const fields = RULE_FILES.map((p, i) => "r" + i + ": history(first: 1, path: " + JSON.stringify(p) + ") { nodes { oid } }").join("\n");
  const query = 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ref(qualifiedName: "refs/heads/main") { target { ... on Commit { recent: history(first: 100) { nodes { oid } } ' + fields + ' } } } } }';
  const base = apiBase.replace(/\/$/, "");
  const json = await request(base + "/graphql", { query, variables: { owner, name } });
  if (json.errors?.length) throw new Error("Reading the rules commit failed: " + json.errors.map((e) => e.message).join("; "));
  const tip = json.data?.repository?.ref?.target;
  if (!tip) throw new Error("Reading the rules commit failed: main was not found.");
  const candidates = [...new Set(RULE_FILES.map((_, i) => tip["r" + i]?.nodes?.[0]?.oid).filter(Boolean))];
  if (!candidates.length || candidates.some((c) => !FULL_SHA.test(c))) throw new Error("No rules commit found on main.");
  if (candidates.length === 1) return candidates[0];

  const recent = (tip.recent?.nodes ?? []).map((n) => n.oid);
  const found = recent.find((c) => candidates.includes(c));
  if (found) return found;

  let latest = candidates[0];
  for (const c of candidates.slice(1)) {
    const cmp = await request(base + "/repos/" + owner + "/" + name + "/compare/" + latest + "..." + c + "?per_page=1");
    if (cmp.status === "ahead") latest = c;
    else if (cmp.status !== "behind" && cmp.status !== "identical") {
      throw new Error("Could not determine which rules commit is latest.");
    }
  }
  return latest;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try {
    console.log(process.argv.includes("--remote") ? await remoteRulesSha() : localRulesSha());
  } catch (err) {
    console.error(err?.message ?? String(err));
    process.exitCode = 1;
  }
}
