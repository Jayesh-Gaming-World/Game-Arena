import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STORY_VIEWS, selectStoryViews } from "./story-campaign-views.mjs";
import { LOBBY_MATRIX, affectedChecks, fullPlan, planOutputs } from "./ci-affected-checks.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const viewNames = ["desktop", "phone", "landscape"];
const storyRows = rows => rows.filter(row => row.args === "--story-campaigns");

test("story shards partition every original view exactly once, preserving viewport/input and layout-only coverage", () => {
  assert.deepEqual(STORY_VIEWS, [
    { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
    { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
    { name: "landscape", viewport: { width: 844, height: 390 }, touch: true, layoutOnly:true },
  ]);
  assert.deepEqual(selectStoryViews(undefined), STORY_VIEWS);
  const rows = storyRows(JSON.parse(fullPlan().matrix).include);
  assert.deepEqual(rows.map(row => row.storyView), viewNames);
  assert.equal(new Set(rows.map(row => row.check)).size, 3);
  assert.deepEqual(rows.flatMap(row => selectStoryViews(row.storyView)), STORY_VIEWS);
  for (const event of ["push", "workflow_dispatch"]) {
    assert.deepEqual(storyRows(JSON.parse(planOutputs(affectedChecks({ event, files: ["docs/ci.md"] })).matrix).include), rows);
  }
  for (const path of ["client/src/story/EmberCircuit.tsx", "tools/story-campaigns.browser.mjs", "tools/story-campaign-views.mjs", "client/assets/arena/sunken-signal.webp"]) {
    assert.deepEqual(JSON.parse(planOutputs(affectedChecks({ event: "pull_request", files: [path] })).matrix).include, rows);
  }
  assert.deepEqual(JSON.parse(planOutputs(affectedChecks({ event: "pull_request", files: ["docs/ci.md"] })).matrix).include, []);
});

test("selection fails on an empty, unknown or duplicate shard rather than skipping tests", () => {
  for (const selection of ["", "mobile", "desktop,phone,unknown", "desktop,desktop", ",phone"]) {
    assert.throws(() => selectStoryViews(selection), /Unknown or duplicate STORY_VIEWS/);
  }
  assert.deepEqual(selectStoryViews("desktop,phone"), STORY_VIEWS.slice(0, 2));
});

test("fail-open matrix and named screenshot artifacts still include all story shards", () => {
  const workflow = read(".github/workflows/lobby-smoke.yml");
  const fallback = workflow.match(/echo 'matrix=([^']+)' >>/);
  assert.ok(fallback, "hardcoded planner fallback missing");
  assert.deepEqual(JSON.parse(fallback[1]).include, LOBBY_MATRIX);
  assert.match(workflow, /STORY_VIEWS: \$\{\{ matrix\.storyView \}\}/);
  assert.match(workflow, /if: always\(\) && matrix\.args == '--story-campaigns'/);
  assert.match(workflow, /name: Story campaign screenshots \(\$\{\{ matrix\.storyView \}\}\)/);
  const browser = read("tools/story-campaigns.browser.mjs");
  assert.match(browser, /for \(const view of views\) await exercise\(view\)/);
  assert.match(browser, /const views = selectStoryViews\(process\.env\.STORY_VIEWS\)/);
  for (const id of ["sunken-signal", "ember-circuit", "skybound-courier", "echoes-archive"]) {
    assert.ok(browser.includes('slug:"' + id + '"'));
  }
});
