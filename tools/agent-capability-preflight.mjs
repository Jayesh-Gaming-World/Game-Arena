// Diagnostic only: reports local observations, not permission or attestation.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 && !result.error ? result.stdout.trim() : null;
}

export function preflight(workspace, { execute = run } = {}) {
  const checks = { repo_access: false, workspace_write: false, docker_access: false };
  let cwd;
  try {
    cwd = realpathSync(workspace);
    if (!statSync(cwd).isDirectory()) return checks;
  } catch { return checks; }
  try {
    checks.repo_access = execute("git", ["rev-parse", "--is-inside-work-tree"], cwd) === "true"
      && Boolean(execute("git", ["rev-parse", "--verify", "HEAD^{commit}"], cwd));
  } catch { /* fail closed */ }
  // Only create a temporary probe in the explicitly supplied agent-owned workspace.
  let probe;
  try {
    probe = mkdtempSync(join(cwd, ".arena-agent-preflight-"));
    const path = join(probe, "probe");
    writeFileSync(path, "ok", { flag: "wx", mode: 0o600 });
    checks.workspace_write = readFileSync(path, "utf8") === "ok";
  } catch { /* fail closed */ }
  finally {
    if (probe) {
      try { rmSync(probe, { recursive: true, force: true }); }
      catch { checks.workspace_write = false; }
    }
  }
  // `docker --version` tests only the CLI; `info` must reach the daemon.
  // This does not create a container or download an image.
  try {
    checks.docker_access = Boolean(execute("docker", ["info", "--format", "{{.ServerVersion}}"], cwd));
  } catch { /* fail closed */ }
  return checks;
}

function main(args) {
  if (args.length !== 2 || args[0] !== "--workspace" || !args[1]) {
    console.error("Usage: node tools/agent-capability-preflight.mjs --workspace <agent-owned clone>");
    process.exitCode = 2;
    return;
  }
  console.log(JSON.stringify(preflight(args[1])));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
