import { buildInfo } from "./build-info.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const client = resolve(root, "client");
const output = resolve(root, "web");

if (!existsSync(resolve(client, "package.json"))) {
  console.error("The Expo client is missing at client/.");
  process.exit(1);
}

rmSync(output, { recursive: true, force: true });
const metadata = JSON.stringify(buildInfo(root));
const result = spawnSync(
  "npx",
  ["expo", "export", "--platform", "web", "--output-dir", output],
  { cwd: client, stdio: "inherit", env: { ...process.env, EXPO_PUBLIC_ARENA_BUILD: metadata } },
);
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
if (!existsSync(resolve(output, "index.html"))) {
  console.error("Expo did not export the web game to web/index.html.");
  process.exit(1);
}
writeFileSync(resolve(output, "build-info.json"), metadata);
console.log("Exported the Expo web game to web/");
