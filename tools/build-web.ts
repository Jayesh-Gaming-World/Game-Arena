import { artPreloadScript } from "./art-preload.mjs";
import { installStartup } from "./startup.mjs";
import { buildInfo, withCommitCount } from "./build-info.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const client = resolve(root, "client");
const output = resolve(root, "web");

if (!existsSync(resolve(client, "package.json"))) {
  console.error("The Expo client is missing at client/.");
  process.exit(1);
}

rmSync(output, { recursive: true, force: true });
const build = await withCommitCount(buildInfo(root), root, process.env, { source: process.env.ARENA_BUILD_SOURCE });
const metadata = JSON.stringify(build);
const result = spawnSync(
  "npx",
  ["expo", "export", "--platform", "web", "--output-dir", output],
  { cwd: client, stdio: "inherit", env: { ...process.env, EXPO_PUBLIC_ARENA_BUILD: metadata } },
);
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
const indexPath = resolve(output, "index.html");
if (!existsSync(indexPath)) {
  console.error("Expo did not export the web game to web/index.html.");
  process.exit(1);
}
writeFileSync(resolve(output, "build-info.json"), metadata);

// The exported page is blank until the JavaScript bundle runs, and browsers paint a blank page
// white. Paint the winter-night backdrop from the very first frame instead, and start fetching the
// home screen's backdrop and title art alongside the bundle rather than after React mounts.
const ARENA_BACKGROUND =
  "radial-gradient(ellipse 900px 520px at 50% -8%, #2b3a6b 0%, #141b33 45%, #080b16 100%) #080b16";

function exportedAsset(prefix: string, extension: string, folder = ""): string | null {
  const dir = resolve(output, "assets", "assets", "winter", folder);
  if (!existsSync(dir)) {
    return null;
  }
  const match = readdirSync(dir).find((name) => name.startsWith(prefix + ".") && name.endsWith(extension));
  return match ? `/assets/assets/winter/${folder ? folder + "/" : ""}${match}` : null;
}

function addInstantBackdrop(html: string): string {
  if (html.includes('id="arena-instant-backdrop"')) {
    return html;
  }
  const art = [
    exportedAsset("night-backdrop", ".webp"),
    exportedAsset("title", ".webp"),
  ].filter((href): href is string => Boolean(href));
  const mediumArt = [
    exportedAsset("night-backdrop", ".webp", "medium"),
    exportedAsset("title", ".webp", "medium"),
  ].filter((href): href is string => Boolean(href));
  const preloads = artPreloadScript(art, mediumArt);
  const head = [
    `<meta name="arena-build" content="${build.id ? encodeURIComponent(build.id) : ""}" />`,
    // Match apiRequest's credentials so the lobby consumes this single fetch.
    `<link rel="preload" as="fetch" href="/api/games/status" crossorigin="use-credentials" />`,
    `<meta name="theme-color" content="#080b16" />`,
    `<meta name="color-scheme" content="dark" />`,
    `<style id="arena-instant-backdrop">
      html,
      body,
      #root {
        background: ${ARENA_BACKGROUND} !important;
        margin: 0;
        padding: 0;
      }
      html,
      body {
        height: 100%;
        color-scheme: dark;
      }
    </style>`,
    preloads,
  ]
    .filter(Boolean)
    .join("\n    ");
  if (!html.includes("</head>")) {
    throw new Error("web/index.html has no </head> to add the instant backdrop to.");
  }
  let next = html.replace("</head>", `  ${head}\n  </head>`);
  // Inline the background on <body> too, so it applies even before the stylesheet is parsed.
  next = next.replace(/<body(\s[^>]*)?>/, (match, attrs: string | undefined) =>
    attrs && /style=/.test(attrs) ? match : `<body${attrs ?? ""} style="background:#080b16">`,
  );
  return next;
}

writeFileSync(indexPath, installStartup(addInstantBackdrop(readFileSync(indexPath, "utf8"))));
console.log("Exported the Expo web game to web/ with the instant dark backdrop.");
