import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function buildInfo(root, env = process.env) {
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout?.trim();
  const sha = env.VERCEL_GIT_COMMIT_SHA || env.ARENA_SHA || git("rev-parse", "HEAD");
  const revision = /^[a-f0-9]{40}$/.test(sha ?? "") ? sha : null;
  const dirty = !env.VERCEL && (env.ARENA_DIRTY === "1" || (!env.ARENA_SHA && Boolean(git("status", "--porcelain"))));
  const builtAt = new Date().toISOString();
  const environment = env.VERCEL_ENV || "local";
  return { version, revision, dirty, environment, builtAt,
    id: env.VERCEL_DEPLOYMENT_ID || builtAt, protocol: 1 };
}
