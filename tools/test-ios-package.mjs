import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(join(root, "client", "App.tsx"), "utf8");
const court = readFileSync(join(root, "client", "src", "Court.tsx"), "utf8");
const hud = readFileSync(join(root, "client", "src", "CourtHud.tsx"), "utf8");
const world = readFileSync(join(root, "client", "src", "CourtWorld.tsx"), "utf8");
const engine = readFileSync(join(root, "client", "src", "freeThrow.ts"), "utf8");
const api = readFileSync(join(root, "client", "src", "api.ts"), "utf8");
const appJson = readFileSync(join(root, "client", "app.json"), "utf8");
const pkg = readFileSync(join(root, "client", "package.json"), "utf8");
const iosDir = join(root, "client", "ios");

// Inspect the application target, never a dependency or a stale workspace.
const infoPlistPath = join(iosDir, "GameArena", "Info.plist");
const infoPlist = existsSync(infoPlistPath) ? readFileSync(infoPlistPath, "utf8") : "";

const checks = [
  [pkg.includes("\"expo\""), "client is an Expo app"],
  [pkg.includes("react-native"), "client uses React Native"],
  [app.includes("Enter a username"), "practice asks for a username"],
  [app.includes("Enter a username before playing.") && app.includes("usernameProblem(playerName)"), "practice requires a username"],
  [app.includes("/api/leaderboard"), "leaderboard comes from the FastAPI API"],
  [engine.includes("SHOTS_PER_SESSION = 10;") && app.includes("shots_taken: SHOTS_PER_SESSION"), "session is 10 free throws"],
  [court.includes("<CourtHud") && hud.includes('<SideMeter name="power"') && hud.includes('<SideMeter name="accuracy"'), "court shows power and accuracy meters"],
  [court.includes("<CourtWorld") && world.includes("<ShotArc") && world.includes("setFromPoints(shot.arc"), "shot arc is drawn"],
  [hud.includes("SHOT_LABELS[shot.kind]") && hud.includes("MAKE") && hud.includes("MISS"), "make or miss is shown"],
  [engine.includes("export function readMeter"), "TypeScript meter logic is in the Expo client"],
  [api.includes('platform === "ios"') && api.includes("http://127.0.0.1:8000"), "iOS default API is the local backend"],
  [api.includes('Platform.OS === "ios"'), "iOS platform is detected"],
  [app.includes("platform: clientPlatform()"), "scores and feedback use the native platform"],
  [app.includes("/api/scores"), "scores go through the API"],
  [app.includes("Bug report") && app.includes("New feature"), "feedback offers bug and feature"],
  [app.includes("/api/feedback"), "feedback posts to the API"],
  [appJson.includes("com.minibasketball.game"), "iOS bundle identifier is set"],
  [appJson.includes("NSAllowsLocalNetworking"), "iOS local networking is allowed"],
  [existsSync(iosDir), "Expo iOS project exists at client/ios"],
  [existsSync(join(iosDir, "GameArena.xcodeproj", "project.pbxproj")), "Game Arena Xcode project exists"],
  [existsSync(infoPlistPath), "Game Arena target Info.plist exists"],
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
