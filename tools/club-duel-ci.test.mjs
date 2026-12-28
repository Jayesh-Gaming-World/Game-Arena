// Feedback #213: the two-player end-screen check only protects Club duels while CI runs it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const file = "tools/club-duel-final.browser.mjs";
const workflow = readFileSync(new URL(".github/workflows/multiplayer-browser.yml", root), "utf8");

test("the Multiplayer browser workflow runs the Club duel end-screen check", () => {
  assert.ok(existsSync(new URL(file, root)));
  assert.match(workflow, /^ +NODE_PATH=\S+ node tools\/club-duel-final\.browser\.mjs http:\/\/127\.0\.0\.1:8046$/m);
  const paths = workflow.slice(0, workflow.indexOf("workflow_dispatch"));
  assert.ok(paths.includes("- '" + file + "'"), "Editing the check must trigger the workflow");
  assert.ok(paths.includes("- 'client/src/club/**'"), "Editing Club must trigger the workflow");
});
