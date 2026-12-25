import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";

// Low Quality (Data Saver) assets: the small model copies and the alley stand-in.
const CLIENT = new URL("../client/", import.meta.url);
const read = (path) => readFileSync(new URL(path, CLIENT), "utf8");

test("every low model exists and is smaller than the full one", () => {
  const pairs = [...read("src/lowModels.ts").matchAll(/models\/([\w-]+)\.glb"\) as number, require\("\.\.\/assets\/models\/low\/([\w-]+)\.glb/g)];
  assert.ok(pairs.length >= 20);
  for (const [, full, low] of pairs) {
    assert.equal(low, full);
    const size = (path) => statSync(new URL(path, CLIENT)).size;
    assert.ok(size("assets/models/low/" + low + ".glb") < size("assets/models/" + full + ".glb"), full);
  }
});

test("Low mode draws its own alley instead of downloading the sculpted one", () => {
  assert.match(read("src/modelSkip.ts"), /"strike-zone-alley",/);
  assert.match(read("src/bowling/Lane.tsx"), /if\(low\) return <LiteRoom\/>;/);
});
