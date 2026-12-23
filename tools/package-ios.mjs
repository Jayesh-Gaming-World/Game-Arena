import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = join(root, "client");

if (!existsSync(join(client, "node_modules"))) {
  const install = spawnSync("npm", ["install"], { cwd: client, stdio: "inherit" });
  if (install.status !== 0) {
    process.exit(install.status ?? 1);
  }
}

if (!existsSync(join(client, "ios"))) {
  const prebuild = spawnSync("npx", ["expo", "prebuild", "--platform", "ios", "--no-install"], {
    cwd: client,
    stdio: "inherit",
  });
  if (prebuild.status !== 0) {
    process.exit(prebuild.status ?? 1);
  }
}

if (!existsSync(join(client, "ios"))) {
  console.error("Expo did not generate the iOS project at client/ios.");
  process.exit(1);
}

console.log(`Expo iOS project: ${join(client, "ios")}`);
