import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packaged = spawnSync("bash", [join(root, "tools", "package-ios.sh")], {
  cwd: root,
  encoding: "utf8",
});
if (packaged.status !== 0) {
  console.error(packaged.stdout);
  console.error(packaged.stderr);
  process.exit(packaged.status ?? 1);
}

const app = readFileSync(join(root, "client", "App.tsx"), "utf8");
const court = readFileSync(join(root, "client", "src", "Court.tsx"), "utf8");
const engine = readFileSync(join(root, "client", "src", "freeThrow.ts"), "utf8");
const api = readFileSync(join(root, "client", "src", "api.ts"), "utf8");
const widget = readFileSync(join(root, "client", "src", "FeedbackWidget.tsx"), "utf8");
const appJson = readFileSync(join(root, "client", "app.json"), "utf8");
const pkg = readFileSync(join(root, "client", "package.json"), "utf8");
const iosDir = join(root, "client", "ios");

function findInfoPlist(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findInfoPlist(path);
      if (nested) {
        return nested;
      }
    } else if (entry.name === "Info.plist") {
      return path;
    }
  }
  return null;
}

const infoPlistPath = existsSync(iosDir) ? findInfoPlist(iosDir) : null;
const infoPlist = infoPlistPath ? readFileSync(infoPlistPath, "utf8") : "";

const checks = [
  [pkg.includes("\"expo\""), "client is an Expo app"],
  [pkg.includes("react-native"), "client uses React Native"],
  [app.includes("Start 10 free throws"), "session is 10 free throws"],
  [court.includes("Shot meter: left/right is direction, up/down is power"), "meter covers power and direction"],
  [court.includes("<Polyline"), "shot arc is drawn"],
  [court.includes("MAKE") && court.includes("MISS"), "make or miss is shown"],
  [court.includes("styles.meterCaption"), "meter caption stays readable outside the scaled SVG"],
  [engine.includes("export function readMeter"), "TypeScript meter logic is in the Expo client"],
  [api.includes('platform === "ios"') && api.includes("http://127.0.0.1:8000"), "iOS default API is the local backend"],
  [api.includes('Platform.OS === "ios"'), "iOS platform is detected"],
  [app.includes('platform: clientPlatform()'), "scores and feedback use the native platform"],
  [app.includes("/api/scores"), "scores go through the API"],
  [widget.includes("Bug report") && widget.includes("Feature request"), "feedback widget offers bug and feature"],
  [app.includes("/api/feedback"), "feedback widget posts to the API"],
  [appJson.includes("com.minibasketball.game"), "iOS bundle identifier is set"],
  [appJson.includes("NSAllowsLocalNetworking"), "iOS local networking is allowed"],
  [existsSync(iosDir), "Expo prebuild generated client/ios"],
  [Boolean(infoPlistPath), "generated iOS Info.plist exists"],
  [infoPlist.includes("NSAllowsLocalNetworking") || infoPlist.includes("NSAllowsArbitraryLoads"), "generated Info.plist allows local HTTP API access"],
  [!existsSync(join(root, "capacitor.config.json")), "Capacitor config is gone"],
  [!existsSync(join(root, "ios", "App")), "Capacitor iOS project is gone"],
];

let failed = 0;
for (const [ok, label] of checks) {
  if (!ok) {
    console.error(`FAIL: ${label}`);
    failed += 1;
  } else {
    console.log(`PASS: ${label}`);
  }
}
process.exit(failed ? 1 : 0);
