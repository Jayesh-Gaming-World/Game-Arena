// Keep the old no-flags run and both new isolated groups in lockstep.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { MULTIPLAYER_CASES, selectMultiplayerCases } from "./multiplayer-ci-plan.mjs";

const workflow = readFileSync(new URL("../.github/workflows/multiplayer-browser.yml", import.meta.url), "utf8");
const script = readFileSync(new URL("./multiplayer.browser.mjs", import.meta.url), "utf8");
function job(id) {
  const start = workflow.indexOf("\n  " + id + ":\n");
  assert.ok(start >= 0, "Missing multiplayer job " + id);
  return workflow.slice(start + 1).split(/\n  [\w-]+:\n/)[0];
}

test("the full multiplayer script retains the original cases, arguments and order", () => {
  const expected = [
    ["queue", [1280, 800]], ["queue", [390, 844]],
    ["pause", ["pool-masters", "Pool Masters", true]],
    ["pause", ["arrow-legends", "Arrow Legends", false]],
    ["club-layout", ["pool-masters"]], ["club-layout", ["spin-clash"]],
    ["club-layout", ["arrow-legends"]], ["club-layout", ["mini-golf-paradise"]],
    ["stage-layout", ["basketball", "#game-frame-basketball #game-body > :first-child"]],
    ["stage-layout", ["bullseye", "#bullseye-stage"]],
    ["stage-layout", ["galaxy-blitz", "#galaxy-stage"]],
    ["stage-layout", ["turbo-rush", "#turbo-stage"]],
    ["stage-layout", ["penalty-kings", "#penalty-stage"]],
    ["stage-layout", ["strike-zone", "#bowling-stage"]],
    ["stage-layout", ["cricket-smash", "#cricket-ground"]],
    ["stage-layout", ["hyper-puck", "#hyperpuck-stage"]],
    ["play", [844, 390, false]], ["play", [568, 320, true]],
  ];
  assert.deepEqual(selectMultiplayerCases().map(({ kind, args }) => [kind, args]), expected);
  assert.equal(new Set(MULTIPLAYER_CASES.map(item => item.id)).size, expected.length);
  assert.match(script, /selectMultiplayerCases\(process\.argv\.slice\(3\)\)/);
  for (const [kind, fn] of Object.entries({
    queue: "checkQueueRefresh", pause: "playSharedPause", "club-layout": "checkClubLayout",
    "stage-layout": "checkStageLayout", play: "play",
  })) {
    assert.ok(script.includes(`case "${kind}": await ${fn}(...args); break;`));
  }
});

test("the two groups partition the full multiplayer run exactly once", () => {
  const layouts = selectMultiplayerCases(["--ci-group=layouts"]);
  const interactions = selectMultiplayerCases(["--ci-group=interactions"]);
  assert.equal(layouts.length, 12);
  assert.equal(interactions.length, 6);
  const union = [...layouts, ...interactions].map(item => item.id);
  assert.equal(new Set(union).size, MULTIPLAYER_CASES.length);
  assert.deepEqual(union.sort(), MULTIPLAYER_CASES.map(item => item.id).sort());
  assert.equal(selectMultiplayerCases(["--queue-reload"]).length, 2);
  assert.equal(selectMultiplayerCases(["--shared-pause"]).length, 2);
  for (const args of [["--ci-group=typo"], ["--ci-group=layouts", "--ci-group=interactions"], ["--unknown"]]) {
    assert.throws(() => selectMultiplayerCases(args));
  }
});

test("path scoping starts no postgres runner when multiplayer is not selected", () => {
  const plan = job("multiplayer-plan"), build = job("multiplayer-build"), shards = job("multiplayer-suites");
  assert.match(plan, /--check "\$CHECK_NAME".*--github-output/);
  assert.match(plan, /if \[ "\$EVENT_NAME" != "pull_request" \]; then/);
  assert.match(plan, /echo "run=true" >> "\$GITHUB_OUTPUT"/);
  assert.doesNotMatch(plan, /services:|npm ci|pip install/);
  for (const content of [build, shards]) {
    assert.match(content, /if: needs\.multiplayer-plan\.outputs\.run != 'false'/);
  }
  assert.doesNotMatch(build, /services:/);
  assert.match(shards, /services:\n      postgres:/);
  assert.match(shards, /localhost|127\.0\.0\.1/);
  assert.match(shards, /DATABASE_URL: postgres:\/\/arena_ci:local_ci_only@127\.0\.0\.1:/);
});

test("every original browser script remains selected with bounded isolated runners and one build", () => {
  const build = job("multiplayer-build"), shards = job("multiplayer-suites");
  assert.match(shards, /fail-fast: false/);
  assert.match(shards, /^      max-parallel: \$\{\{ github\.event_name == 'pull_request' && 1 \|\| 2 \}\}$/m);
  assert.match(shards, /group: \[turbo-live, layouts, interactions, club-duel-final\]/);
  const scripts = [...shards.matchAll(/\bnode (tools\/[\w-]+\.browser\.mjs) http:\/\/127\.0\.0\.1:8046/g)].map(match => match[1]);
  assert.deepEqual(scripts, [
    "tools/multiplayer.browser.mjs", "tools/club-join-notice.browser.mjs",
    "tools/club-duel-final.browser.mjs", "tools/turbo-live.browser.mjs",
  ]);
  assert.match(shards, /layouts\|interactions\)\s+node tools\/multiplayer\.browser\.mjs.*--ci-group="\$MULTIPLAYER_GROUP"/);
  assert.match(shards, /if \[ "\$MULTIPLAYER_GROUP" = interactions \]; then\s+node tools\/club-join-notice\.browser\.mjs/);
  assert.match(shards, /club-duel-final\)\s+node tools\/club-duel-final\.browser\.mjs/);
  assert.match(shards, /turbo-live\)\s+node tools\/turbo-live\.browser\.mjs/);
  assert.match(shards, /Unknown multiplayer shard"; exit 1/);
  assert.match(build, /npm run build/);
  assert.doesNotMatch(shards, /npm run build|npm ci/);
  assert.match(build, /ci-web-artifact\.sh pack/);
  assert.match(shards, /ci-web-artifact\.sh unpack/);
  assert.match(build, /ref: \$\{\{ inputs\.sha \|\| github\.sha \}\}/);
  assert.match(shards, /ref: \$\{\{ inputs\.sha \|\| github\.sha \}\}/);
  assert.match(shards, /name: Game layout screenshots - \$\{\{ matrix\.group \}\}/);
});

test("two-players fails closed except explicit skip or all selected work succeeding", () => {
  const gate = job("two-players");
  assert.match(gate, /name: two-players/);
  assert.match(gate, /needs: \[multiplayer-plan, multiplayer-build, multiplayer-suites\]/);
  assert.match(gate, /always\(\)/);
  const command = gate.split("        run: |\n")[1].split("\n      - ")[0].split("\n").map(line => line.replace(/^ {10}/, "")).join("\n");
  const verify = (plan, selected, build, suites) => spawnSync("bash", ["-c", command], {
    encoding: "utf8", env: {
      ...process.env, PLAN_RESULT: plan, SELECTED: selected, BUILD_RESULT: build, SUITES_RESULT: suites,
    },
  }).status;
  assert.equal(verify("success", "false", "skipped", "skipped"), 0);
  assert.equal(verify("success", "true", "success", "success"), 0);
  for (const inputs of [
    ["success", "true", "success", "failure"],
    ["success", "true", "success", "cancelled"],
    ["success", "true", "success", "skipped"],
    ["success", "true", "failure", "skipped"],
    ["failure", "false", "skipped", "skipped"],
    ["success", "", "skipped", "skipped"],
    ["success", "false", "success", "success"],
    ["cancelled", "", "", ""],
  ]) assert.notEqual(verify(...inputs), 0, inputs.join("/"));
});
