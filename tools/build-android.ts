import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const client = resolve(root, "client");
const androidHome = process.env.ANDROID_HOME?.trim() || resolve(homedir(), "android-sdk");

function run(command: string, args: string[], cwd = client) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ANDROID_HOME: androidHome },
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (!existsSync(resolve(androidHome, "platforms/android-35")) && !existsSync(resolve(androidHome, "platforms/android-36"))) {
  console.error(`Android SDK platforms are missing under ${androidHome}.`);
  process.exit(1);
}

if (!existsSync(resolve(client, "android/app"))) {
  run("npx", ["expo", "prebuild", "--platform", "android", "--no-install"]);
}

const manifestPath = resolve(client, "android/app/src/main/AndroidManifest.xml");
const manifest = readFileSync(manifestPath, "utf8");
if (!manifest.includes("android:usesCleartextTraffic=")) {
  writeFileSync(
    manifestPath,
    manifest.replace("<application ", '<application android:usesCleartextTraffic="true" '),
  );
}

writeFileSync(resolve(client, "android/local.properties"), `sdk.dir=${androidHome}\n`);
run(
  "./gradlew",
  ["assembleRelease", "--no-daemon", "--init-script", resolve(client, "maven-mirror.init.gradle")],
  resolve(client, "android"),
);
console.log(`APK: ${resolve(client, "android/app/build/outputs/apk/release/app-release.apk")}`);
