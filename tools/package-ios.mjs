#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(root, "web");
const iosWww = join(root, "ios", "www");
const sharedIndex = join(webDir, "index.html");

function isSharedFreeThrowClient() {
  if (!existsSync(sharedIndex)) {
    return false;
  }
  return readFileSync(sharedIndex, "utf8").includes("Free-throw practice");
}

function copySharedClient() {
  rmSync(iosWww, { recursive: true, force: true });
  mkdirSync(iosWww, { recursive: true });
  cpSync(webDir, iosWww, { recursive: true });
}

function patchFile(path, replacements) {
  if (!existsSync(path)) {
    return;
  }
  let text = readFileSync(path, "utf8");
  for (const [from, to] of replacements) {
    text = text.split(from).join(to);
  }
  writeFileSync(path, text);
}

function patchIosPlatform() {
  const tsPlatform = `function nativePlatform(): NativePlatform {
  const capacitor = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  const reported = capacitor?.getPlatform?.();
  if (reported === "ios" || reported === "android" || reported === "web") {
    return reported;
  }
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return "ios";
  }
  if (capacitor || /Android/i.test(navigator.userAgent)) {
    return "android";
  }
  return "web";
}

function defaultApiBase(): string {
  const platform = nativePlatform();
  if (platform === "android") {
    return "http://10.0.2.2:8000";
  }
  if (platform === "ios") {
    return "http://127.0.0.1:8000";
  }
  return "";
}`;

  const jsPlatform = `function nativePlatform() {
    const reported = window.Capacitor && typeof window.Capacitor.getPlatform === "function"
      ? window.Capacitor.getPlatform()
      : "";
    if (reported === "ios" || reported === "android" || reported === "web") {
      return reported;
    }
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      return "ios";
    }
    if (window.Capacitor || /Android/i.test(navigator.userAgent)) {
      return "android";
    }
    return "web";
  }
  function defaultApiBase() {
    const platform = nativePlatform();
    if (platform === "android") {
      return "http://10.0.2.2:8000";
    }
    if (platform === "ios") {
      return "http://127.0.0.1:8000";
    }
    return "";
  }`;

  patchFile(join(iosWww, "src", "main.ts"), [
    [
      `function isAndroidPackage(): boolean {
  return Boolean((window as Window & { Capacitor?: unknown }).Capacitor) || /Android/i.test(navigator.userAgent);
}

function defaultApiBase(): string {
  if (isAndroidPackage()) {
    return "http://10.0.2.2:8000";
  }
  return "";
}`,
      `type NativePlatform = "web" | "android" | "ios";

${tsPlatform}`,
    ],
    ['platform: isAndroidPackage() ? "android" : "web"', "platform: nativePlatform()"],
    ['from "../../shared/freeThrow.js"', 'from "../shared/freeThrow.js"'],
  ]);

  patchFile(join(iosWww, "app.js"), [
    [
      `function isAndroidPackage() {
    return Boolean(window.Capacitor) || /Android/i.test(navigator.userAgent);
  }
  function defaultApiBase() {
    if (isAndroidPackage()) {
      return "http://10.0.2.2:8000";
    }
    return "";
  }`,
      jsPlatform,
    ],
    ['platform: isAndroidPackage() ? "android" : "web"', "platform: nativePlatform()"],
  ]);
}

if (isSharedFreeThrowClient()) {
  copySharedClient();
  const compiled = join(iosWww, "app.js");
  if (!existsSync(compiled) && existsSync(join(webDir, "app.js"))) {
    cpSync(join(webDir, "app.js"), compiled);
  }
}

if (!existsSync(join(iosWww, "index.html")) || !existsSync(join(iosWww, "app.js"))) {
  throw new Error("iOS packaging needs the shared free-throw web client in web/ or ios/www.");
}

patchIosPlatform();
ensureFeedbackWidget();
console.log("Packaged shared free-throw client for iOS at ios/www");

function ensureFeedbackWidget() {
  const widgetDir = join(root, "ios", "feedback");
  const htmlPath = join(iosWww, "index.html");
  const cssPath = join(iosWww, "css", "styles.css");
  let html = readFileSync(htmlPath, "utf8");
  if (!html.includes('id="feedback-toggle"')) {
    const widget = readFileSync(join(widgetDir, "widget.html"), "utf8");
    html = html.replace("</body>", `${widget}\n    <script src="feedback.js"></script>\n  </body>`);
    writeFileSync(htmlPath, html);
  } else if (!html.includes('src="feedback.js"')) {
    html = html.replace("</body>", '    <script src="feedback.js"></script>\n  </body>');
    writeFileSync(htmlPath, html);
  }

  cpSync(join(widgetDir, "feedback.js"), join(iosWww, "feedback.js"));
  mkdirSync(join(iosWww, "src"), { recursive: true });
  cpSync(join(widgetDir, "feedback.ts"), join(iosWww, "src", "feedback.ts"));

  if (existsSync(cssPath)) {
    let css = readFileSync(cssPath, "utf8");
    if (!css.includes(".feedback-toggle")) {
      css += `

.feedback-toggle {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 20;
  min-width: 112px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}

.feedback-panel {
  position: fixed;
  right: 16px;
  bottom: 72px;
  z-index: 20;
  width: min(360px, calc(100vw - 32px));
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 16px;
  display: grid;
  gap: 10px;
}

.feedback-panel.hidden { display: none; }

.feedback-panel fieldset label {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.feedback-panel textarea {
  min-height: 96px;
  width: 100%;
  border: 1px solid var(--line);
  background: #1a100c;
  color: var(--ink);
  border-radius: 10px;
  padding: 10px 12px;
  font: inherit;
}
`;
      writeFileSync(cssPath, css);
    }
  }
}
