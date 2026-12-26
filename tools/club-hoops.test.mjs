import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  startPractice,
  createPractice,
  updatePractice,
} from "../client/src/freeThrow.ts";

const ts = createRequire(new URL("../client/package.json", import.meta.url))(
  "typescript",
);
const code = readFileSync(
  new URL("../client/src/club/arenaDuel.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(code, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const arena = {};
runInNewContext(outputText, { exports: arena, require: () => ({}) });

test("Both Fast Hoops seats get all ten identical targets regardless of makes, and solo clears the room seed", () => {
  function targets(room, makes) {
    const round = createPractice();
    startPractice(round, arena.roomRandom(room));
    const points = [];
    for (let i = 0; i < 10; i++) {
      points.push([round.hoopX, round.hoopZ]);
      round.makes += Number(makes);
      round.phase = "result";
      updatePractice(round, 0.02);
    }
    assert.equal(round.phase, "done");
    startPractice(round);
    assert.equal(round.hoopRandom, undefined);
    assert.equal(round.makes, 0);
    return points;
  }
  assert.deepEqual(targets("first", true), targets("first", false));
  assert.notDeepEqual(targets("first", true), targets("next", true));
});
