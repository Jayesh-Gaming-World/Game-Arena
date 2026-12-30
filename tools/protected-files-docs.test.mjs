import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTECTED_PATHS } from "./check_pr_rules.mjs";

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
  ["maintainer-only edits", /Only the repository maintainer \(`jayeshVenkat`\) may modify `AGENTS\.md` or any other protected repository file/],
  ["protected files are read-only for non-maintainers", /All non-maintainer contributors must treat protected files as read-only/],
  ["pre-submission check before committing, pushing, or opening a PR", /Before committing, pushing, or opening a PR, inspect the proposed changes against upstream `main` and verify that no unauthorized protected-file modifications are included/],
  ["diff against upstream main", /git diff --name-only origin\/main\.\.\.HEAD/],
  ["remove unauthorized changes while preserving unrelated work", /If an unauthorized modification is detected, remove it from the proposed changes while preserving unrelated work/],
  ["report the dependency and request a separate maintainer-owned change", /If the task requires a protected-file modification, report the dependency to the maintainer and request a separate maintainer-owned change/],
  ["never rely on CI to catch unauthorized changes", /Never intentionally submit unauthorized protected-file changes or rely on CI to catch them/],
  ["applies to every human, AI assistant, agent, and automated scheduler", /applies to every human, AI assistant, agent, and automated scheduler/],
  ["enforce-rules retained as secondary enforcement", /existing `enforce-rules` CI check is retained as a secondary enforcement mechanism/],
];

for (const doc of DOCS) {
  for (const [name, pattern] of CONTRACT) {
    test(doc + " protected-files contract: " + name, () => {
      // CONTRIBUTING.md carries the maintainer-agent rule proposed for AGENTS.md.
      const expected = doc === "CONTRIBUTING.md" && name === "maintainer-only edits"
        ? /Only `jayeshVenkat` \(the human repository owner\), CI Agent and Code Review Agent may write `AGENTS\.md`/
        : pattern;
      assert.match(section(doc), expected, doc + " is missing: " + name);
    });
  }

  test(doc + " lists every protected path enforced by enforce-rules", () => {
    const body = section(doc);
    assert.ok(PROTECTED_PATHS.length > 0, "PROTECTED_PATHS must not be empty");
    for (const p of PROTECTED_PATHS) {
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
  // CONTRIBUTING.md carries the proposed enforce-rules job paragraph until the
  // CI Agent applies the same wording to AGENTS.md.
  const proposed = /The `enforce-rules` job inside `\.github\/workflows\/lobby-smoke\.yml` is protected the same way.*?\[docs\/ci\.md\]\(docs\/ci\.md#protected-enforce-rules-job-feedback-249\)\. /;
  const contributing = section("CONTRIBUTING.md").replace(proposed, "");
  // Until the maintainer agents apply the proposed AGENTS.md wording, these
  // are the only two permitted differences: the old and the new edit rule.
  const previous = "Only the repository maintainer (`jayeshVenkat`) may modify `AGENTS.md` or any other protected repository file.";
  const current = "Only `jayeshVenkat` (the human repository owner), CI Agent and Code Review Agent may write `AGENTS.md`. Build Agents and contributor agents never edit it. Only the repository maintainer (`jayeshVenkat`) may modify any other protected repository file.";
  assert.equal(section("AGENTS.md").replace(previous, current), contributing);
});

test("enforce-rules still blocks non-maintainer protected-file changes", async () => {
  const { evaluatePrRules } = await import("./check_pr_rules.mjs");
  for (const p of PROTECTED_PATHS) {
    const r = evaluatePrRules({
      author: "vsundramurthy",
      title: "Docs (#190)",
      body: "Feedback: #190\nLifecycle-Owner: vsundramurthy (chatgpt)",
      files: [p],
    });
    assert.equal(r.ok, false, "collaborator edit of " + p + " must fail enforce-rules");
    assert.deepEqual(r.protectedChanges, [p]);
  }
  const workflow = readFileSync(resolve(root, ".github/workflows/lobby-smoke.yml"), "utf8");
  assert.match(workflow, /tools\/check_pr_rules\.mjs/);
});

test("protected-file docs say a current-head approval from a maintainer passes enforce-rules", () => {
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md", "docs/agents/maintainer/ci.md", "docs/ci.md"]) {
    const text = readFileSync(resolve(root, doc), "utf8").replace(/\s+/g, " ");
    assert.match(text, /APPROVED` review on that pull request's current head SHA/, doc);
    assert.match(text, /approval on an older head does not count/i, doc);
  }
});
