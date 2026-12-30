// Feedback #209: docs/ci-commands.md must say how to reproduce every browser check CI runs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOBBY_MATRIX } from "./ci-affected-checks.mjs";
import { browserCommands } from "./ci-browser-suites.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const workflows = [".github/workflows/browser-tests.yml", ".github/workflows/multiplayer-browser.yml"];
const guide = read("docs/ci-commands.md");

for (const workflow of workflows) {
  test("docs/ci-commands.md gives the local command for every browser test in " + workflow, () => {
    const files = [...new Set([...read(workflow).matchAll(/\bnode (tools\/[\w-]+\.browser\.mjs)/g)].map(match => match[1]))];
    assert.ok(files.length, "Found no browser tests; has the workflow format changed?");
    const missing = files.filter(file => !guide.includes("node " + file));
    assert.deepEqual(missing, [], "Add these to \"Run locally\" in docs/ci-commands.md");
  });
}

test("docs/ci-commands.md lists each Lobby startup check by name with the commands CI runs", () => {
  const checks = LOBBY_MATRIX.map(entry => entry.check);
  assert.ok(checks.length, "Found no checks");
  const missing = checks.flatMap(name => {
    const commands = browserCommands(name).map(args => "`node " + args.join(" ") + "`");
    const row = "| " + name + " | " + commands.join("<br>") + " |";
    return guide.split("\n").includes(row) ? [] : [row];
  });
  assert.deepEqual(missing, [], "Add these rows to \"Every browser check\" in docs/ci-commands.md");
});

test("docs/ci-commands.md lists every two-players command with the local server address", () => {
  const commands = [...read(workflows[1]).matchAll(/\bnode (tools\/[\w-]+\.browser\.mjs http:\/\/127\.0\.0\.1:\d+)/g)].map(match => "node " + match[1]);
  assert.ok(commands.length, "Found no two-players commands; has the workflow format changed?");
  const block = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(match => match[1].trim()).find(code => code.includes("tools/multiplayer.browser.mjs"));
  assert.deepEqual(block?.split("\n"), commands, "List the two-players commands together, in CI order, in docs/ci-commands.md");
});

test("docs/ci-commands.md is open to contributors and linked from docs/ci.md", async () => {
  const { evaluatePrRules, PROTECTED_PATHS } = await import("./check_pr_rules.mjs");
  const { RULE_FILES } = await import("./rules-sha.mjs");
  const path = "docs/ci-commands.md";
  assert.ok(!PROTECTED_PATHS.includes(path));
  assert.ok(!RULE_FILES.some(rule => path === rule || path.startsWith(rule + "/")));
  const owners = read(".github/CODEOWNERS").split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  for (const line of owners) {
    const pattern = line.split(/\s+/)[0].replace(/^\//, "");
    const covered = pattern === "*" || pattern === path ||
      (pattern.endsWith("/**") && path.startsWith(pattern.slice(0, -2))) ||
      (pattern.endsWith("/") && path.startsWith(pattern));
    assert.ok(!covered, path + " must not be a protected rule file: " + line);
  }
  const tick = String.fromCharCode(96);
  const result = evaluatePrRules({
    author: "vsundramurthy",
    title: "Add browser command (#370)",
    body: "Feedback: " + tick + "#370" + tick + "\nLifecycle-Owner: vsundramurthy (chatgpt)",
    files: [path],
  });
  assert.deepEqual(result.protectedChanges, []);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.ok(read("docs/ci.md").includes("](ci-commands.md)"));
});

test("docs/ci-commands.md documents manual browser test dispatch", () => {
  for (const command of [
    "gh workflow run browser-tests.yml --repo Jayesh-Gaming-World/Game-Arena\n",
    "gh workflow run browser-tests.yml --repo Jayesh-Gaming-World/Game-Arena -f ref=<branch-tag-or-commit>\n",
    "gh run list --repo Jayesh-Gaming-World/Game-Arena --workflow browser-tests.yml\n",
  ]) {
    assert.ok(guide.includes(command), "Missing dispatch command: " + command.trim());
  }
  const policy = read("docs/ci.md");
  assert.ok(policy.includes("](ci-commands.md#run-the-browser-tests-manually)"));
  assert.ok(!policy.includes("gh workflow run browser-tests.yml"));
  assert.ok(policy.includes("It runs on a nightly schedule at 10:00 UTC and on manual dispatch."));
});
