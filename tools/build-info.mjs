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
