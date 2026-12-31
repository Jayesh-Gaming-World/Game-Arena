import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTECTED_PATHS, PROTECTED_PREFIXES } from "./check_pr_rules.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const HEADING = "## Protected repository files — mandatory pre-submission validation";
const DOCS = ["AGENTS.md", "CONTRIBUTING.md"];

function section(doc) {
  const text = readFileSync(resolve(root, doc), "utf8");
  const start = text.indexOf(HEADING);
  assert.ok(start >= 0, doc + " needs the section \"" + HEADING + "\"");
  assert.equal(text.indexOf(HEADING, start + 1), -1, doc + " should contain the section only once");
  const rest = text.slice(start + HEADING.length);
  const end = rest.search(/\n## /);
  // Collapse wrapping so phrases can be matched across line breaks.
  return (end >= 0 ? rest.slice(0, end) : rest).replace(/\s+/g, " ");
}

const CONTRACT = [
  ["maintainer-only edits", /Only the maintainer agents, CI Agent and Code Review Agent, may write `AGENTS\.md` or any other rule file/],
  ["protected files are read-only for non-maintainers", /All non-maintainer contributors must treat protected files as read-only/],
  ["pre-submission check before committing, pushing, or opening a PR", /Before committing, pushing, or opening a PR, inspect the proposed changes against upstream `main` and verify that no unauthorized protected-file modifications are included/],
  ["diff against upstream main", /git diff --name-only origin\/main\.\.\.HEAD/],
  ["remove unauthorized changes while preserving unrelated work", /If an unauthorized modification is detected, remove it from the proposed changes while preserving unrelated work/],
  ["report the dependency and request a separate maintainer-owned change", /If the task requires a protected-file modification, report the dependency to the maintainer and request a separate maintainer-owned change/],
  ["never rely on CI to catch unauthorized changes", /Never intentionally submit unauthorized protected-file changes or rely on CI to catch them/],
  ["applies to every human, AI assistant, agent, and automated scheduler", /applies to every human, AI assistant, agent, and automated scheduler/],
  ["authenticated maintainer authorship", /using its own authenticated GitHub maintainer login/],
  ["App authorship optional", /GitHub App `game-arena-grok-bot\[bot\]` remains optional/],
  ["independent human approval for sensitive changes", /trusted-approver changes and approval\/merge enforcement code and workflows require independent human approval on the current head/],
  ["verified maintainer exemption is scoped", /Verified maintainer authors can change ordinary code and workflows without separate human approval/],
  ["agent instructions require recognized safe edits", /Only checker-recognized safe edits to agent instructions qualify for the routine exemption/],
  ["standard merge remains independent", /only CI may merge and it cannot merge its own PR/],
  ["owner release requires a reservation and an approved head", /verified owner with a live `reserve_maintainer_merge` reservation may merge their own approved head/],
  ["enforce-rules retained as secondary enforcement", /existing `enforce-rules` CI check is retained as a secondary enforcement mechanism/],
];

for (const doc of DOCS) {
  for (const [name, pattern] of CONTRACT) {
    test(doc + " protected-files contract: " + name, () => {
      assert.match(section(doc), pattern, doc + " is missing: " + name);
    });
  }

  test(doc + " lists every protected path enforced by enforce-rules", () => {
    const body = section(doc);
    assert.ok(PROTECTED_PATHS.length > 0, "PROTECTED_PATHS must not be empty");
    for (const p of [...PROTECTED_PATHS, ...PROTECTED_PREFIXES]) {
      assert.ok(body.includes("`" + p + "`"), doc + " does not list protected path " + p);
    }
  });

  test(doc + " protected-files section links resolve", () => {
    const body = section(doc);
    const links = [...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
    assert.ok(links.length > 0, doc + " protected-files section should link the enforcement sources");
    for (const link of links) {
      if (/^(https?:|mailto:)/.test(link)) continue;
      const target = link.split("#")[0];
      if (!target) continue;
      assert.ok(existsSync(resolve(root, dirname(doc), target)), doc + " has a broken link: " + link);
    }
  });
}

test("AGENTS.md and CONTRIBUTING.md use the same protected-files section", () => {
  assert.equal(section("AGENTS.md"), section("CONTRIBUTING.md"));
});

test("enforce-rules still blocks non-maintainer protected-file changes", async () => {
  const { evaluatePrRules } = await import("./check_pr_rules.mjs");
  for (const p of PROTECTED_PATHS) {
    const r = evaluatePrRules({
      author: "outside-contributor",
      trustedApprovers: ["vsundramurthy"],
      title: "Docs (#190)",
      body: "Feedback: #190\nLifecycle-Owner: outside-contributor (chatgpt)",
      files: [p],
    });
    assert.equal(r.ok, false, "collaborator edit of " + p + " must fail enforce-rules");
    assert.deepEqual(r.protectedChanges, [p]);
  }
  const workflow = readFileSync(resolve(root, ".github/workflows/lobby-smoke.yml"), "utf8");
  assert.match(workflow, /node tools\/check_pr_rules\.mjs/);
});

test("maintainer exemptions retain independent approval for enforcement and unknown instructions", async () => {
  const { requiresHumanApproval } = await import("./check_pr_rules.mjs");
  const identity = { author: "vsundramurthy", owner: "vsundramurthy", trustedApprovers: ["vsundramurthy"] };
  assert.equal(requiresHumanApproval([".github/workflows/browser-tests.yml"], identity), false);
  for (const path of ["AGENTS.md", ".github/CODEOWNERS", "tools/check_pr_rules.mjs",
    "tools/maintainer-approvers.json", "backend/app/maintainer_merge.py",
    ".github/workflows/lobby-smoke.yml"]) {
    assert.equal(requiresHumanApproval([path], identity), true, path);
  }
  assert.equal(requiresHumanApproval([".github/workflows/browser-tests.yml"],
    { ...identity, author: "outside-contributor" }), true);
});

test("protected-file docs distinguish required human approval from maintainer exemptions", () => {
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md", "docs/ci.md", "docs/agents/maintainer/ci.md"]) {
    const text = readFileSync(resolve(root, doc), "utf8").replace(/\s+/g, " ");
    assert.match(text, /protected-file approval policy/i, doc);
    assert.match(text, /independent human approval|independent human maintainer|independent eligible human/i, doc);
    assert.match(text, /current head|current-head/i, doc);
    assert.match(text, /safe.edit|safe edits/i, doc);
    assert.match(text, /contributor protections?|contributor protection/i, doc);
  }
});

test("every protected path has both existing independent human code owners", () => {
  const entries = readFileSync(resolve(root, ".github/CODEOWNERS"), "utf8")
    .split(/\r?\n/).filter(line => line.trim() && !line.startsWith("#"))
    .map(line => line.trim().split(/\s+/));
  const hasBoth = owners => owners.includes("@jayeshVenkat") && owners.includes("@vsundramurthy");
  for (const [path, ...owners] of entries) {
    assert.ok(hasBoth(owners), path + " must retain both independent maintainers");
  }
  for (const prefix of PROTECTED_PREFIXES) {
    assert.ok(entries.some(([path, ...owners]) => path === "/" + prefix + "**" && hasBoth(owners)), prefix);
  }
  for (const path of PROTECTED_PATHS) {
    const effective = entries.filter(([pattern]) => pattern === "/" + path ||
      (pattern.endsWith("/**") && ("/" + path).startsWith(pattern.slice(0, -2)))).at(-1);
    assert.ok(effective && hasBoth(effective.slice(1)), path + " lacks two human code owners");
  }
});
