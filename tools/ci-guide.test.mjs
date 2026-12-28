// Feedback #209: docs/ci.md must say how to reproduce every browser check CI runs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const workflows = [".github/workflows/lobby-smoke.yml", ".github/workflows/multiplayer-browser.yml"];
const guide = read("docs/ci.md");

for (const workflow of workflows) {
  test("docs/ci.md gives the local command for every browser test in " + workflow, () => {
    const files = [...new Set([...read(workflow).matchAll(/\bnode (tools\/[\w-]+\.browser\.mjs)/g)].map(match => match[1]))];
    assert.ok(files.length, "Found no browser tests; has the workflow format changed?");
    const missing = files.filter(file => !guide.includes("node " + file));
    assert.deepEqual(missing, [], "Add these to \"Run locally\" in docs/ci.md");
  });
}
