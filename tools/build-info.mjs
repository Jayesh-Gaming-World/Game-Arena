import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Plain Compose has no host shell to run git, and the web image has no Git CLI.
function checkoutRevision(source) {
  if (!source) return null;
  const read = (file) => {
    try {
      return readFileSync(join(source, ".git", file), "utf8").trim();
    } catch {
      return "";
    }
  };
  const head = read("HEAD");
  if (!head.startsWith("ref: ")) return head;
  const ref = head.slice(5);
  if (!ref.startsWith("refs/heads/") || ref.includes("..")) return null;
  return read(ref) || read("packed-refs").split("\n")
    .find(line => line.endsWith(" " + ref))?.split(" ")[0];
}

export function buildInfo(root, env = process.env) {
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout?.trim();
  const sha = env.VERCEL_GIT_COMMIT_SHA || env.ARENA_SHA || git("rev-parse", "HEAD")
    || checkoutRevision(env.ARENA_BUILD_SOURCE);
  const revision = /^[a-f0-9]{40}$/.test(sha ?? "") ? sha : null;
  const dirty = !env.VERCEL && (env.ARENA_DIRTY === "1" || (!env.ARENA_SHA && Boolean(git("status", "--porcelain"))));
  const builtAt = new Date().toISOString();
  const environment = env.VERCEL_ENV || "local";
  return { version, revision, dirty, environment, builtAt,
    id: env.VERCEL_DEPLOYMENT_ID || builtAt, protocol: 1 };
}

// Number of commits reachable from the built revision. It only grows along main,
// so a client can subtract its own count from the server's to learn how many
// updates landed since the tab loaded.
const GITHUB_COMMITS = "https://api.github.com/repos/Jayesh-Gaming-World/Game-Arena/commits";

function positiveInteger(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

// Vercel and GitHub Actions check out shallow clones, where `git rev-list --count`
// only counts the fetched commits (often 1). Never trust a shallow count.
export function localCommitCount(root, revision, run = spawnSync) {
  const git = (...args) => run("git", args, { cwd: root, encoding: "utf8" });
  const shallow = git("rev-parse", "--is-shallow-repository");
  if (shallow.status !== 0 || shallow.stdout?.trim() !== "false") return null;
  const target = revision && /^[a-f0-9]{40}$/.test(revision) ? revision : "HEAD";
  const count = git("rev-list", "--count", target);
  return count.status === 0 ? positiveInteger(count.stdout) : null;
}

// The public commits listing paginates one commit per page, so the last page
// number in the Link header is the reachable commit count.
export async function githubCommitCount(revision, fetcher = fetch) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? "")) return null;
  try {
    const response = await fetcher(`${GITHUB_COMMITS}?sha=${revision}&per_page=1`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "game-arena-build" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const link = response.headers.get("link") || "";
    const last = /[?&]page=(\d+)>;\s*rel="last"/.exec(link);
    if (last) return positiveInteger(last[1]);
    if (/rel="next"/.test(link)) return null;
    const body = await response.json();
    return Array.isArray(body) ? positiveInteger(body.length) : null;
  } catch {
    return null;
  }
}

// Docker builds only see .git/HEAD and refs (no objects, often no Git CLI), so
// they fall back to the GitHub count. When no reliable count exists the field is
// null and clients show a plain "Update available".
export async function withCommitCount(build, root, env = process.env, options = {}) {
  const override = positiveInteger(env.ARENA_COMMIT_COUNT);
  let commitCount = override;
  if (!commitCount && build.revision) {
    commitCount = localCommitCount(options.source || root, build.revision, options.run);
    if (!commitCount && env.ARENA_COMMIT_COUNT_OFFLINE !== "1") {
      commitCount = await githubCommitCount(build.revision, options.fetch);
    }
  }
  return { ...build, commitCount: commitCount ?? null };
}
