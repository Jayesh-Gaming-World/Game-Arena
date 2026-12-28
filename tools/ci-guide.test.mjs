// Feedback #209: docs/ci.md must say how to reproduce every browser check CI runs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOBBY_MATRIX } from "./ci-affected-checks.mjs";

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
  const workflow = read(workflows[0]);
  // Feedback #237: the plan job builds the dynamic matrix from LOBBY_MATRIX.
  const checks = LOBBY_MATRIX.map(entry => ({ name: entry.check, args: entry.args }));
  // Each branch of the shell script handles one matrix argument; the last one is the default.
  const branches = new Map([...workflow.matchAll(/"\$\{\{ matrix\.args \}\}" = "(--[\w-]+)" \]; then\n([\s\S]*?)(?=\n\s+(?:elif|else)\b)/g)].map(match => [match[1], match[2]]));
  const fallback = workflow.match(/\n\s+else\n([\s\S]*?)\n\s+fi\n/)?.[1];
  assert.ok(checks.length && branches.size && fallback, "Found no checks; has the workflow format changed?");
  const missing = [];
  for (const { name, args } of checks) {
    const script = (branches.get(args) ?? fallback).replaceAll("${{ matrix.args }}", args);
    const commands = [...script.matchAll(/\bnode (tools\/.+)/g)].map(match => "`node " + match[1].trim() + "`");
    assert.ok(commands.length, "Found no command for " + name);
    const row = "| " + name + " | " + commands.join("<br>") + " |";
    if (!guide.split("\n").includes(row)) missing.push(row);
  }
  assert.deepEqual(missing, [], "Add these rows to \"Every browser check\" in docs/ci.md");
});

test("docs/ci.md lists every two-players command with the local server address", () => {
  const commands = [...read(workflows[1]).matchAll(/\bnode (tools\/[\w-]+\.browser\.mjs http:\/\/127\.0\.0\.1:\d+)/g)].map(match => "node " + match[1]);
  assert.ok(commands.length, "Found no two-players commands; has the workflow format changed?");
  const block = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(match => match[1].trim()).find(code => code.includes("tools/multiplayer.browser.mjs"));
  assert.deepEqual(block?.split("\n"), commands, "List the two-players commands together, in CI order, in docs/ci.md");
});
