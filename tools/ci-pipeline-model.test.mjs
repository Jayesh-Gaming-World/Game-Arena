// Developer > CI Pipeline: front-end model helpers for the queue and the run graph.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  CI_RUN_MAP_POLL_MS, STATE_FILTERS, edgePath, formatDuration, layoutCards, matrixProgressLabel, matchesFilter,
  nodeMatchesFilter, safeGithubUrl, shortSha,
} from "../client/src/dev/ciRunMapModel.ts";
import { canOpenRun, orderedGroups, ownerLabel } from "../client/src/dev/ciPipelineModel.ts";

test("durations read like GitHub's run graph", () => {
  assert.equal(formatDuration(3), "3s");
  assert.equal(formatDuration(57), "57s");
  assert.equal(formatDuration(278), "4m 38s");
  assert.equal(formatDuration(3723), "1h 2m 3s");
  assert.equal(formatDuration(null), "");
});

test("polling stays within 15 to 30 seconds", () => {
  assert.ok(CI_RUN_MAP_POLL_MS >= 15_000 && CI_RUN_MAP_POLL_MS <= 30_000);
  assert.deepEqual(STATE_FILTERS.map((f) => f.value), ["all", "running", "queued", "passed", "failed", "skipped"]);
});

test("status filter treats pending as waiting and cancelled as failed", () => {
  assert.equal(matchesFilter("pending", "queued"), true);
  assert.equal(matchesFilter("cancelled", "failed"), true);
  assert.equal(matchesFilter("passed", "running"), false);
  const matrix = { kind: "matrix", state: "running", entries: [{ state: "passed" }, { state: "running" }] };
  assert.equal(nodeMatchesFilter(matrix, "passed"), true);
  assert.equal(nodeMatchesFilter(matrix, "failed"), false);
});

test("matrix cards show completed over total", () => {
  assert.equal(matrixProgressLabel({ completed: 14, total: 23 }), "14/23 jobs completed");
  assert.equal(matrixProgressLabel({}), "0/0 jobs completed");
});

test("links are limited to https github.com and SHAs are shortened", () => {
  assert.equal(safeGithubUrl("https://github.com/a/b"), "https://github.com/a/b");
  assert.equal(safeGithubUrl("javascript:alert(1)"), "");
  assert.equal(shortSha("7e374a2757cb84be077a328b652a3f8d371a9d4e"), "7e374a2");
  assert.equal(shortSha("nope"), "");
});

test("layout puts columns left to right and grows an expanded matrix", () => {
  const nodes = new Map([
    ["plan", { id: "plan", kind: "job" }],
    ["lobby", { id: "lobby", kind: "matrix", entries: [{}, {}, {}] }],
    ["green", { id: "green", kind: "job" }],
  ]);
  const cards = [{ id: "c1", column: 0, nodes: ["plan"] }, { id: "c2", column: 1, nodes: ["lobby"] }, { id: "c3", column: 2, nodes: ["green"] }];
  const collapsed = layoutCards(cards, nodes, new Set());
  const [a, b, c] = ["c1", "c2", "c3"].map((id) => collapsed.placed.find((p) => p.id === id));
  assert.ok(a.x < b.x && b.x < c.x);
  const expanded = layoutCards(cards, nodes, new Set(["lobby"]));
  assert.ok(expanded.placed.find((p) => p.id === "c2").height > b.height);
  assert.match(edgePath(a, b), /^M .* C /);
});

test("queue groups keep admitted first and only admitted rows open the run view", () => {
  const groups = [
    { key: "draft", label: "Draft", count: 1, pulls: [{ number: 2 }] },
    { key: "admitted", label: "Admitted", count: 0, pulls: [] },
    { key: "ci_stopped", label: "CI stopped", count: 0, pulls: [] },
  ];
  assert.deepEqual(orderedGroups(groups).map((g) => g.key), ["admitted", "draft"]);
  assert.equal(canOpenRun({ admitted: true }), true);
  assert.equal(canOpenRun({ admitted: false }), false);
  assert.equal(ownerLabel(null), "Unknown owner");
});

test("desktop queue reserves enough width for every GitHub link", () => {
  const css = readFileSync(new URL("../client/src/dev/ciRunMap.css", import.meta.url), "utf8");
  const desktop = css.match(/@media \(min-width: 761px\) \{([\s\S]*?)\n\}/);
  assert.ok(desktop, "desktop queue layout is defined");
  const columns = desktop[1].match(/\.devcrm-queue-static \{ grid-template-columns: ([^;]+); \}/);
  assert.ok(columns);
  const last = columns[1].trim().match(/(\d+)px$/);
  assert.ok(last && Number(last[1]) >= 52, "the final column must fit the GitHub link");
  assert.match(css, /\.devcrm-chevron, \.devcrm-queue-static \.devcrm-link \{ grid-area: chev; \}/);
});

test("phone and short landscape give the Refresh button room for its label", () => {
  const css = readFileSync(new URL("../client/src/dev/ciRunMap.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 720px\), \(max-height: 500px\) \{\s*\.devcrm \.devfb-heading \.devcrm-controls \.devfb-btn:not\(\[aria-label\]\) \{ width: auto;/);
});

test("main view includes separate browser workflow runs and lookup errors", () => {
  const source = readFileSync(new URL("../client/src/dev/CiRunMapPage.web.tsx", import.meta.url), "utf8");
  const main = source.split('} else if (selection.kind === "main") {')[1]?.split("} else {")[0];
  assert.ok(main);
  assert.match(main, /next\.run \? \[\{ run: next\.run/);
  assert.match(main, /\.\.\.\(next\.other_runs \?\? \[\]\)\.map/);
  assert.match(main, /heading: run\.workflow \|\| "Browser tests"/);
  assert.match(main, /next\.other_runs_error/);
});
