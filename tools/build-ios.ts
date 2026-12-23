import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const client = resolve(root, "client");

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd: client, stdio: "inherit", env: process.env });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (!existsSync(resolve(client, "ios"))) {
  run("npx", ["expo", "prebuild", "--platform", "ios", "--no-install"]);
}

if (!existsSync(resolve(client, "ios"))) {
  console.error("Expo did not generate the iOS project at client/ios.");
  process.exit(1);
}

console.log(`Expo iOS project: ${resolve(client, "ios")}`);
if (process.platform !== "darwin") {
  console.log("Building the iOS app needs macOS and Xcode. On a Mac, run npm run ios from client/, or open the Xcode workspace in client/ios.");
}
