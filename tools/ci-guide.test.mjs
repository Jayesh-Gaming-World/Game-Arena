// Feedback #209: docs/ci.md must say how to reproduce every browser check CI runs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOBBY_MATRIX } from "./ci-affected-checks.mjs";
import { browserCommands } from "./ci-browser-suites.mjs";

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

test("docs/ci.md lists each Lobby startup check by name with the commands CI runs", () => {
  const checks = LOBBY_MATRIX.map(entry => entry.check);
  assert.ok(checks.length, "Found no checks");
  const missing = checks.flatMap(name => {
    const commands = browserCommands(name).map(args => "`node " + args.join(" ") + "`");
    const row = "| " + name + " | " + commands.join("<br>") + " |";
    return guide.split("\n").includes(row) ? [] : [row];
  });
  assert.deepEqual(missing, [], "Add these rows to \"Every browser check\" in docs/ci.md");
  const contributing = read("CONTRIBUTING.md");
  assert.match(guide, /infra-only rerun policy \(staged; not active\)/i);
  assert.match(guide, /AGENTS\.md.*all-reruns ban/s);
  for (const term of ["once per commit SHA", "failed job only", "rerun-request:", "grok-bot",
    "priority:high", "runner timeout before tests ran", "empty commits", "all four mandatory"]) {
    assert.ok(guide.toLowerCase().includes(term.toLowerCase()), "CI guide is missing rerun policy term: " + term);
  }
  assert.match(contributing, /infra-only rerun policy.*staged/i);
  assert.ok(contributing.includes("docs/ci.md#infra-only-rerun-policy-staged-not-active"));
  assert.match(contributing, /empty commits/i);

});

test("docs/ci.md lists every two-players command with the local server address", () => {
  const commands = [...read(workflows[1]).matchAll(/\bnode (tools\/[\w-]+\.browser\.mjs http:\/\/127\.0\.0\.1:\d+)/g)].map(match => "node " + match[1]);
  assert.ok(commands.length, "Found no two-players commands; has the workflow format changed?");
  const block = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(match => match[1].trim()).find(code => code.includes("tools/multiplayer.browser.mjs"));
  assert.deepEqual(block?.split("\n"), commands, "List the two-players commands together, in CI order, in docs/ci.md");
});
