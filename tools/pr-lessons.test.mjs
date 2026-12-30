import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePrRules, bodyFeedbackIds, findFeedbackIds } from "./check_pr_rules.mjs";

const CLI = fileURLToPath(new URL("./check_pr_rules.mjs", import.meta.url));
const template = readFileSync(new URL("../.github/PULL_REQUEST_TEMPLATE.md", import.meta.url), "utf8");
const own = "Feedback: #93\nLifecycle-Owner: jayeshVenkat (grok-bot)\n\n";
const pr = (body) => ({
  author: "jayeshVenkat",
  title: "Add lesson guidance (#93)",
  body,
  files: ["tools/check_pr_rules.mjs", "tools/pr-lessons.test.mjs"],
});

function runCli(body, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pr-lessons-"));
  try {
    const summary = join(dir, "summary.md");
    const res = spawnSync(process.execPath, [CLI, "-"], {
      encoding: "utf8",
      input: JSON.stringify({ ...pr(body), ...extra }),
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    });
    return res;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const lessonWarning = (r) => r.warnings.filter((w) => /Lessons/.test(w));

test("lesson ids inside a Lessons section are exempt from the one-feedback rule", () => {
  const bodies = [
    own + "## Lessons\n\n- #270: applied\n- #302: n/a, no visual changes\n\n## Verification\nTests pass.",
    own + "## Lessons\n- feedback #270: applied\n- Feedback item #302: n/a, unrelated\n- **Feedback #313**: applied",
    own + "### Lessons\r\n- feedback #270: applied\r\n",
    own + "Lessons: feedback #270: applied",
    own + "Lessons:\n- feedback #270: applied\n- #302: n/a, unrelated",
    own + "**Lessons:** feedback #270: applied",
    "## Lessons\n- feedback #270: applied\n\n" + own,
  ];
  for (const body of bodies) {
    const r = evaluatePrRules(pr(body));
    assert.equal(r.ok, true, body + "\n" + r.errors.join("\n"));
    assert.deepEqual(r.feedbackIds, [93], body);
    assert.deepEqual(bodyFeedbackIds(body), [93], body);
    assert.deepEqual(lessonWarning(r), [], body);
  }
});

test("other feedback references outside the Lessons section still fail", () => {
  const bodies = [
    own + "See feedback #270.\n\n## Lessons\n- #302: applied",
    own + "## Lessons\n- #302: applied\n\n## Verification\nSee feedback #270.",
    own + "## Lessons\n- #302: applied\n\n### Notes\nSee feedback #270.",
    own + "## Lessons\n- #302: applied\n\n---\nSee feedback #270.",
    own + "## Lessons\n- #302: applied\n\nFeedback: #270",
    own + "Lessons: none relevant (list_feedback tag=ci)\nSee feedback #270.",
    own + "Lessons: #302: applied\n- feedback #270: applied",
    own + "Lessons:\n- #302: applied\n\nSee feedback #270.",
    own + "<!--\n## Lessons\n-->\nSee feedback #270.",
    own + "~~~\n## Lessons\n~~~\nSee feedback #270.",
    own + "## Lessons learned\nSee feedback #270.",
  ];
  for (const body of bodies) {
    const r = evaluatePrRules(pr(body));
    assert.equal(r.ok, false, body);
    assert.match(r.errors.join(" "), /More than one feedback item/, body);
    assert.deepEqual(r.feedbackIds, [93, 270], body);
  }
});

test("Lessons section does not replace the PR's own feedback line or exempt the title", () => {
  const missing = evaluatePrRules(pr("Lifecycle-Owner: jayeshVenkat (grok-bot)\n\n## Lessons\n- feedback #93: applied"));
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(" "), /PR body must include/);

  const title = evaluatePrRules({ ...pr(own + "## Lessons\n- #270: applied"), title: "Feedback #270 (#93)" });
  assert.equal(title.ok, false);
  assert.deepEqual(findFeedbackIds({ title: "Feedback #270 (#93)", body: own + "## Lessons\n- #270: applied" }), [93, 270]);
});

test("missing or empty Lessons only warns and the enforce-rules CLI exits 0", () => {
  const filledTemplate = template
    .replace("Feedback: `#<id>`", "Feedback: `#93`")
    .replace(/^Rules: <sha>$/m, "Rules: " + "c".repeat(40))
    .replace(/^Lifecycle-Owner: <github_login> \(<actor>\)$/m, "Lifecycle-Owner: jayeshVenkat (grok-bot)");
  const bodies = [
    own,
    own + "## Lessons",
    own + "## Lessons\n\n<!-- fill this in -->\n\n## Verification\nTests pass.",
    own + "## Lessons\n- \n- \n",
    own + "Lessons:",
    own + "Lessons: <!-- fill this in -->",
    own + "<!-- Lessons: none relevant (list_feedback tag=ci) -->",
    filledTemplate,
  ];
  for (const body of bodies) {
    const r = evaluatePrRules(pr(body));
    assert.equal(r.ok, true, body + "\n" + r.errors.join("\n"));
    assert.deepEqual(r.errors, []);
    assert.equal(lessonWarning(r).length, 1, body);
    const cli = runCli(body);
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    assert.match(cli.stdout, /::warning title=enforce-rules::.*Lessons/);
    assert.match(cli.stdout, /### Warnings/);
    assert.doesNotMatch(cli.stdout, /::error/);
  }
});

test("a Lessons warning does not hide other rule failures", () => {
  const cli = runCli(own, { title: "No feedback suffix" });
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /::warning title=enforce-rules::/);
  assert.match(cli.stdout, /::error title=enforce-rules::PR title must end/);
});

test("PR template contains a Lessons section that accepts a list or the single-line form", () => {
  assert.match(template, /^## Lessons$/m);
  assert.ok(template.includes("#<feedback id>: applied"));
  assert.ok(template.includes("#<id>: n/a, <reason>"));
  assert.ok(template.includes("Lessons: none relevant (list_feedback <how called>)"));

  const filled = template
    .replace("Feedback: `#<id>`", "Feedback: `#93`")
    .replace(/^Lifecycle-Owner: <github_login> \(<actor>\)$/m, "Lifecycle-Owner: jayeshVenkat (grok-bot)")
    .replace("## Lessons", "## Lessons\n\n- feedback #270: applied\n- #302: n/a, unrelated");
  for (const body of [
    filled,
    own + "Lessons: none relevant (list_feedback scope=all_games)",
    own + "## Lessons\n\nLessons: none relevant (list_feedback game=fast_hoops)",
  ]) {
    const cli = runCli(body);
    assert.equal(cli.status, 0, body + "\n" + cli.stdout + cli.stderr);
    assert.doesNotMatch(cli.stdout, /::warning/);
    assert.match(cli.stdout, /Feedback referenced: .*#93/);
  }
});

test("AGENTS.md, CONTRIBUTING.md and review knowledge document the non-blocking Lessons rule", () => {
  for (const file of ["../CONTRIBUTING.md", "../docs/review-knowledge.md"]) {
    const doc = readFileSync(new URL(file, import.meta.url), "utf8");
    const start = doc.indexOf("## PR Lessons section (non-blocking)");
    assert.ok(start >= 0, file);
    const rest = doc.slice(start + 3);
    const end = rest.search(/\n## /);
    const section = end >= 0 ? rest.slice(0, end) : rest;
    assert.match(section, /Build Agents/);
    assert.match(section, /list_feedback/);
    assert.ok(section.includes("has_learning: true"));
    assert.match(section, /list_lessons. is planned and not built yet/);
    assert.match(section, /never fails or holds up a PR/);
    assert.match(section, /Code Review Agent/);
  }
});

test("template and warning direct agents to the available list_feedback tool", () => {
  const warnings = lessonWarning(evaluatePrRules(pr(own)));
  assert.equal(warnings.length, 1);
  for (const text of [template, warnings[0]]) {
    assert.match(text, /list_feedback with has_learning: true, filtered by scope, game or tag/);
    assert.doesNotMatch(text, /list_lessons/);
  }
  for (const file of ["../CONTRIBUTING.md", "../docs/review-knowledge.md"]) {
    const doc = readFileSync(new URL(file, import.meta.url), "utf8");
    const start = doc.indexOf("## PR Lessons section (non-blocking)");
    assert.ok(start >= 0, file);
    const rest = doc.slice(start + 3);
    const end = rest.search(/\n## /);
    const section = end >= 0 ? rest.slice(0, end) : rest;
    for (const filter of ["scope", "game", "tag"]) {
      assert.ok(section.includes("list_feedback({ has_learning: true, " + filter + ":"), file + " " + filter);
    }
    assert.doesNotMatch(section, /call .list_lessons|list_lessons\(\{/);
  }
});
