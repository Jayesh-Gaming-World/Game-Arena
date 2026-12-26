import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");
const { outputText } = ts.transpileModule(readFileSync(new URL("../client/src/dev/feedbackModel.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const model = {};
runInNewContext(outputText, { exports: model, URL });

const REPO = "https://github.com/Jayesh-Gaming-World/Game-Arena";
const links = (value) => JSON.parse(JSON.stringify(model.prDetailLinks(value))).map((l) => [l.text, l.href]);
const rendered = (value) => JSON.parse(JSON.stringify(model.parsePrDetails(value)))
  .map((p) => (p.kind === "link" ? "[" + p.text + "]" : p.text)).join("");

test("full Game-Arena PR URLs become PR chips", () => {
  assert.deepEqual(links("https://github.com/Jayesh-Gaming-World/Game-Arena/pull/91"), [["PR #91", REPO + "/pull/91"]]);
  assert.deepEqual(links("https://github.com/jayesh-gaming-world/game-arena/pull/91/files"), [["PR #91", REPO + "/pull/91"]]);
});

test("PR references and bare #numbers open the pull request", () => {
  for (const text of ["PR #89", "PR#89", "PR 89", "pull/89", "#89"]) {
    assert.deepEqual(links(text), [[text, REPO + "/pull/89"]], text);
  }
  assert.deepEqual(links("PR #36 / #39"), [["PR #36", REPO + "/pull/36"], ["#39", REPO + "/pull/39"]]);
});

test("commit SHAs in main (...) open the commit", () => {
  assert.deepEqual(links("main (61be5ec)"), [["61be5ec", REPO + "/commit/61be5ec"]]);
  assert.deepEqual(links("main (PR #50 / 074c5d1, 47ee285)"), [
    ["PR #50", REPO + "/pull/50"], ["074c5d1", REPO + "/commit/074c5d1"], ["47ee285", REPO + "/commit/47ee285"],
  ]);
  assert.equal(rendered("defaced facade"), "defaced facade");
  assert.deepEqual(links("main (5502539)"), [["5502539", REPO + "/commit/5502539"]]);
});

test("mixed sentences keep their text and drop a repeated URL for the same PR", () => {
  const value = "Fixed in PR #30 https://github.com/Jayesh-Gaming-World/Game-Arena/pull/30 (commit 37f1fd6). Production deployment not verified.";
  assert.equal(rendered(value), "Fixed in [PR #30] (commit [37f1fd6]). Production deployment not verified.");
  assert.deepEqual(links(value), [["PR #30", REPO + "/pull/30"], ["37f1fd6", REPO + "/commit/37f1fd6"]]);
});

test("other http(s) links stay as written hosts, unsafe schemes never link", () => {
  assert.deepEqual(links("see https://github.com/other/repo/pull/5."), [["github.com/other/repo/pull/5", "https://github.com/other/repo/pull/5"]]);
  assert.deepEqual(links("javascript:alert(1)"), []);
  assert.deepEqual(links("data:text/html,hi"), []);
  assert.deepEqual(links(null), []);
  assert.deepEqual(links(""), []);
});
