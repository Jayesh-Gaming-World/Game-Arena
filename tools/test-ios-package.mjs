import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packaged = spawnSync(process.execPath, [join(root, "tools", "package-ios.mjs")], {
  cwd: root,
  encoding: "utf8",
});
if (packaged.status !== 0) {
  console.error(packaged.stdout);
  console.error(packaged.stderr);
  process.exit(packaged.status ?? 1);
}

const html = readFileSync(join(root, "ios", "www", "index.html"), "utf8");
const js = readFileSync(join(root, "ios", "www", "app.js"), "utf8");
const ts = readFileSync(join(root, "ios", "www", "src", "main.ts"), "utf8");
const shared = readFileSync(join(root, "ios", "www", "shared", "freeThrow.ts"), "utf8");
const feedbackJs = readFileSync(join(root, "ios", "www", "feedback.js"), "utf8");
const css = readFileSync(join(root, "ios", "www", "css", "styles.css"), "utf8");

const checks = [
  [html.includes("Free-throw practice"), "index.html is the free-throw client"],
  [html.includes("Start 10 free throws"), "session is 10 free throws"],
  [js.includes("Shot meter: left/right is direction, up/down is power"), "meter covers power and direction"],
  [js.includes("shot.arc.forEach"), "shot arc is drawn"],
  [js.includes('practice.lastShot.made ? "MAKE" : "MISS"'), "make or miss is shown"],
  [js.includes("platform: nativePlatform()"), "scores use the native platform"],
  [js.includes('return "ios"'), "iOS platform is detected"],
  [js.includes("http://127.0.0.1:8000"), "iOS default API is the local backend"],
  [ts.includes("platform: nativePlatform()"), "TypeScript client submits native platform"],
  [shared.includes("export function readMeter"), "shared TypeScript meter logic is packaged"],
  [js.includes("/api/scores"), "scores go through the API"],
  [html.includes("Bug report") && html.includes("Feature request"), "feedback widget offers bug and feature"],
  [html.includes('src="feedback.js"'), "iOS client loads the feedback widget"],
  [feedbackJs.includes("/api/feedback"), "feedback widget posts to the API"],
  [feedbackJs.includes('return "ios"'), "feedback widget reports the iOS platform"],
  [css.includes(".feedback-toggle"), "feedback widget is styled for the packaged client"],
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
