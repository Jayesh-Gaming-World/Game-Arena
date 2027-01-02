import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const ts = createRequire(new URL("../client/package.json", import.meta.url))("typescript");
const source = readFileSync(new URL("../client/src/gamerId.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const module = { exports: {} };
runInNewContext(outputText, { module, exports: module.exports });
const { gamerIdFormatProblem, changesLabel, limitFromError, saveFailure } = module.exports;

test("Gamer ID format matches the server rules", () => {
  for (const ok of ["Sol", "Solar_Fox-7", "7Comets", "a".repeat(20)]) assert.equal(gamerIdFormatProblem(ok), "", ok);
  for (const bad of ["", "ab", "a".repeat(21), "_Fox", "Fox_", "Solar__Fox", "Solar Fox", "Sol@r", "Zoë"]) {
    assert.notEqual(gamerIdFormatProblem(bad), "", bad);
  }
});

test("the editor says how many changes are left and when the next one unlocks", () => {
  assert.equal(changesLabel(5, null), "5 of 5 changes left this month");
  assert.equal(changesLabel(4, null), "4 of 5 changes left this month");
  assert.equal(
    changesLabel(0, "2027-01-25T18:00:00Z"),
    "0 of 5 changes left this month — next change available Jan 25, 2027",
  );
  assert.equal(changesLabel(0, "not a date"), "0 of 5 changes left this month");
});

test("a used-up limit reply is read from the error body", () => {
  assert.deepEqual(
    { ...limitFromError('{"detail":"x","changes_remaining":0,"next_available_at":"2027-01-25T18:00:00Z"}') },
    { remaining: 0, nextAt: "2027-01-25T18:00:00Z" },
  );
  assert.equal(limitFromError('{"detail":"Too many requests"}'), null);
  assert.equal(limitFromError("<html>"), null);
});

test("only a temporary save failure lets the same Gamer ID be sent again", () => {
  for (const status of [null, 429, 500, 503]) {
    assert.deepEqual({ ...saveFailure(status) }, { tone: "retry", message: "Could not save. Try again." }, String(status));
  }
  assert.equal(saveFailure(409).tone, "bad");
  assert.match(saveFailure(409).message, /^Already taken/);
  assert.deepEqual({ ...saveFailure(422, "Not allowed") }, { tone: "bad", message: "Not allowed" });
});
