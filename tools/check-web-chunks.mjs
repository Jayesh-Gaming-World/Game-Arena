// Run after the production export: node tools/check-web-chunks.mjs [web-directory]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";

const root = process.argv[2] ?? "web";
const read = path => readFileSync(join(root, path));
const html = read("index.html").toString();
const initial = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"/g)].map(match => match[1]);
assert(initial.length, "Missing entry scripts");
const scripts = initial.map(read);
const bytes = scripts.reduce((sum, script) => sum + gzipSync(script).length, 0);
console.log(`Initial JavaScript: ${bytes} bytes gzipped`);

const paths = new Set(scripts.flatMap(script =>
  [...script.toString().matchAll(/"(\/_expo\/static\/js\/web\/[^"]+\.js)"/g)].map(match => match[1])
));
for (const path of paths) assert(read(path).length, path);
for (const game of ["Court", "Bullseye", "GalaxyBlitz", "TurboRush", "StrikeZone", "CricketSmash", "HyperPuck", "PenaltyKings", "ArenaShop"]) {
  const chunk = [...paths].find(path => basename(path).startsWith(game + "-"));
  assert(chunk, `Missing lazy chunk for ${game}`);
  assert(!html.includes(chunk), `${game} loaded by initial HTML`);
}
// Catch shared 3D dependencies moving back into the lobby even if the screens stay split.
assert(bytes < 300_000, "Initial JS exceeds the 300 kB gzip budget");
