import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
function feature(name) {
  const source = readFileSync(new URL("../client/src/gameFeatures/" + name + ".ts", import.meta.url), "utf8");
  const exports = {};
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports });
  return exports;
}
const plain = value => JSON.parse(JSON.stringify(value));

test("Bullseye challenge events keep score, completion, and bullseye semantics", () => {
  const { bullseyeProgress } = feature("bullseye.progress");
  assert.deepEqual(plain(bullseyeProgress({ score: 50, label: "Bullseye" }, true, 137, "event-a")), {
    game: "bullseye", data: { event_id: "event-a", score: 50, bullseye: true, game_finished: true, game_score: 137 },
  });
  assert.deepEqual(plain(bullseyeProgress({ score: 7, label: "Outer bull" }, false, 7, "event-b")), {
    game: "bullseye", data: { event_id: "event-b", score: 7, bullseye: false, game_finished: false, game_score: 7 },
  });
});

test("game-specific challenge reports preserve the queue's wire protocol", () => {
  const { galaxyProgress } = feature("galaxy.progress");
  const { turboProgress } = feature("turbo-rush.progress");
  const { bowlingProgress } = feature("strike-zone.progress");
  assert.deepEqual(plain(galaxyProgress({ kills: 8, bosses: 1, gameFinished: false, score: 1600 }, "galaxy")), {
    game: "galaxy", data: { event_id: "galaxy", kills: 8, bosses: 1, game_finished: false, game_score: 1600 },
  });
  assert.deepEqual(plain(turboProgress({ distance: 4.5, nearMisses: 23, gameFinished: true, score: 1500 }, "turbo")), {
    game: "turbo", data: { event_id: "turbo", distance: 4.5, near_misses: 23, game_finished: true, game_score: 1500 },
  });
  assert.deepEqual(plain(bowlingProgress({ pins: 10, strikes: 1, spares: 0, gameFinished: true, score: 150 }, "bowling")), {
    game: "bowling", data: { event_id: "bowling", pins: 10, strikes: 1, spares: 0, game_finished: true, game_score: 150 },
  });
});

test("all scoped game features supply instructions", () => {
  const expected = {
    "fast-hoops": "BASKETBALL_HOW_TO", bullseye: "BULLSEYE_HOW_TO",
    galaxy: "GALAXY_HOW_TO", "turbo-rush": "TURBO_HOW_TO",
    "strike-zone": "BOWLING_HOW_TO", "penalty-kings": "PENALTY_HOW_TO", story: "STORY_HOW_TO",
  };
  for (const [file, name] of Object.entries(expected)) {
    const lines = feature(file)[name];
    assert.ok(Array.isArray(lines) && lines.length >= 3, file);
    assert.ok(lines.every(line => typeof line === "string" && line.trim().length > 0), file);
  }
});
