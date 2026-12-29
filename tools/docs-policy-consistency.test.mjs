// Docs policy consistency contract: copies of repository policy must not drift
// from the canonical rules on current main (feedback: docs policy drift).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const SOURCE_OF_TRUTH = "AGENTS.md";

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir + "/" + entry.name;
    if (entry.isDirectory()) out.push(...walk(path));
    else if (entry.name.endsWith(".md")) out.push(path);
  }
  return out.sort();
}

// The agent instructions the Feedback MCP server sends to every client.
export function mcpInstructions(source) {
  const block = source.match(/^INSTRUCTIONS = \(\n([\s\S]*?)^\)\n/m);
  assert.ok(block, "backend/app/feedback_mcp.py should define INSTRUCTIONS = (...)");
  const parts = [...block[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse('"' + m[1] + '"'));
  assert.ok(parts.length > 0, "INSTRUCTIONS should contain string literals");
  return parts.join("");
}

function loadSources() {
  const files = ["AGENTS.md", "CONTRIBUTING.md", "CLAUDE.md", "docs/ci.md", ...walk("docs/bots")];
  const sources = files.map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
  const mcp = "backend/app/feedback_mcp.py";
  sources.push({ path: mcp + " (INSTRUCTIONS)", text: mcpInstructions(readFileSync(join(root, mcp), "utf8")) });
  return sources;
}

// Collapse wrapping and markdown emphasis so phrases match across line breaks,
// keeping a map from collapsed offsets back to original offsets for line numbers.
function collapse(text) {
  // Drop markdown link targets and HTML anchors; their slugs repeat heading words.
  text = text.replace(/\]\([^)\s]*\)|<a id="[^"]*"><\/a>/g, (m) => " ".repeat(m.length));
  let flat = "";
  const map = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "*" || ch === "\u0060") continue;
    if (/\s/.test(ch)) {
      if (!space && flat.length) { flat += " "; map.push(i); }
      space = true;
      continue;
    }
    space = false;
    flat += ch;
    map.push(i);
  }
  return { flat, line: (offset) => text.slice(0, map[offset] ?? 0).split("\n").length };
}

// Text of the clause around a match: back to the previous sentence/clause break
// and forward to the next one, so a negation only counts inside its own clause.
function clauseBefore(flat, start) {
  const cut = Math.max(...[". ", "; ", ": ", " | "].map((sep) => flat.lastIndexOf(sep, start - 1)));
  return flat.slice(Math.max(cut + 1, start - 160), start);
}

const NEGATED = /\b(never|not|no|don't|do not|cannot|can't|without|declin\w*|refus\w*|reject\w*|ban(s|ned)?|forbid\w*|prohibit\w*|avoid)\b/i;

export const RULES = [
  {
    id: "no-reruns",
    // Asking for, allowing or performing a CI rerun.
    patterns: [
      /\bre-?runs?\b/gi,
      /\bre-?running\b/gi,
    ],
    allowed: (flat, m) => {
      const before = clauseBefore(flat, m.index);
      const after = flat.slice(m.index, m.index + 60);
      if (NEGATED.test(before)) return true;
      // "CI rerun policy" names the policy; it does not ask for a rerun.
      if (/^re-?run policy/i.test(after)) return true;
      // rerun-request: comments are the thing CI declines.
      if (/^rerun-request/i.test(after) && /declin|no reruns/i.test(flat.slice(m.index, m.index + 80) + before)) return true;
      // Running tests again on your own machine is not a CI rerun.
      if (/\btests?\b[^.;]{0,40}\blocally\b/i.test(after)) return true;
      // GitHub itself re-running a workflow on an event is a description, not a request.
      if (/\b(edit|edited|edits|title or body)\b/i.test(before)) return true;
      return false;
    },
  },
  {
    id: "merge-main-not-rebase-or-force-push",
    patterns: [/\brebas(e|es|ed|ing)\b/gi, /\bforce[- ]push(es|ed|ing)?\b/gi, /\bpush\s+(--force|-f)\b/gi, /--force-with-lease\b/gi],
    allowed: (flat, m) => NEGATED.test(clauseBefore(flat, m.index)) || /^\S+\s+(is|are)\s+(never|not)\b/i.test(flat.slice(m.index, m.index + 40)),
  },
  {
    id: "ready-anytime",
    // Requiring checks to pass, or CI to be green, before a PR is marked ready.
    patterns: [
      /\b(must|should|need(s)? to|have to|has to)\s+(all\s+)?(pass|be green|succeed)\b[^.;|]{0,80}?\bbefore\b[^.;|]{0,60}?\b(marked|marking|mark)\b[^.;|]{0,20}?\bready\b/gi,
      /\bbefore\b[^.;|]{0,30}?\b(marked|marking)\b[^.;|]{0,20}?\bready\b[^.;|]{0,60}?\b(checks?|CI)\b[^.;|]{0,30}?\b(must|should|need)/gi,
      /\b(wait|waits|waiting)\s+(for|until)\s+(CI|the checks|checks|all checks)\b[^.;|]{0,40}?\bbefore\b[^.;|]{0,30}?\bready\b/gi,
      /\bmark(s|ed|ing)?\b[^.;|]{0,30}?\bready\b[^.;|]{0,20}?\b(only\s+)?(after|once|when)\s+(CI|all checks|the checks|checks|every check)\b[^.;|]{0,30}?\b(pass|green|succeed)/gi,
    ],
    allowed: (flat, m) => /\b(not|no|never|without|doesn't|does not)\b/i.test(m[0]),
  },
  {
    id: "agent-role-names",
    // Role names use "Agent" (Build Agent, CI Agent, Code Review Agent), not "bot".
    patterns: [/\b(CI|Build|Review|Code[- ]Review|Author|Maintainer|Contributor|Admin)[- ]bots?\b/gi],
    allowed: () => false,
  },
];

export function findContradictions(rule, text) {
  const { flat, line } = collapse(text);
  const hits = [];
  for (const pattern of rule.patterns) {
    for (const m of flat.matchAll(pattern)) {
      if (rule.allowed(flat, m)) continue;
      hits.push({ line: line(m.index), excerpt: flat.slice(Math.max(0, m.index - 60), m.index + m[0].length + 40) });
    }
  }
  return hits;
}
const sources = loadSources();
const agents = sources.find((s) => s.path === SOURCE_OF_TRUTH);

test("the policy sources under test are all present", () => {
  const paths = sources.map((s) => s.path);
  for (const required of ["AGENTS.md", "CONTRIBUTING.md", "CLAUDE.md", "docs/ci.md", "docs/bots/maintainer/ci.md", "docs/bots/maintainer/code-review.md"]) {
    assert.ok(paths.includes(required), "missing policy source " + required);
  }
  assert.ok(sources.some((s) => s.path.startsWith("backend/app/feedback_mcp.py")), "missing Feedback MCP instructions");
});

for (const rule of RULES) {
  // AGENTS.md is the source of truth and only jayeshVenkat edits it. If it
  // contradicts a rule, skip that one check with the line named instead of
  // weakening the rule, and leave the decision to jayeshVenkat.
  const agentHits = findContradictions(rule, agents.text);
  for (const src of sources) {
    const name = src.path + " does not contradict the " + rule.id + " rule";
    if (src.path === SOURCE_OF_TRUTH && agentHits.length) {
      const where = agentHits.map((h) => "AGENTS.md:" + h.line + " \"" + h.excerpt.trim() + "\"").join("; ");
      test(name, { skip: "AGENTS.md contradicts " + rule.id + " at " + where + ". Only jayeshVenkat edits AGENTS.md; decision needed from jayeshVenkat." }, () => {});
      continue;
    }
    test(name, () => {
      const hits = findContradictions(rule, src.text);
      assert.deepEqual(hits.map((h) => src.path + ":" + h.line + " \"" + h.excerpt.trim() + "\""), [], src.path + " contradicts the " + rule.id + " rule");
    });
  }
}

const CANONICAL = [
  ["no-reruns", /Failed GitHub Actions jobs are never retried or rerun, including test failures, flakes and infrastructure failures\./],
  ["no-reruns", /declines every `rerun-request:` \(no reruns at all\)/],
  ["merge-main-not-rebase-or-force-push", /Never force-push or discard local work\./],
  ["ready-anytime", /Implement, test locally, push and mark ready\. No claim, no CI wait\./],
  ["agent-role-names", /\| 1 \| Build \| Build Agent \(Maintainer or Contributor\)/],
  ["agent-role-names", /\| 2 \| CI admission \| CI Agent \(Maintainer\)/],
  ["agent-role-names", /Code Review Agent \(Maintainer\) reviews, CI Agent \(Maintainer\) merges/],
];

for (const [rule, pattern] of CANONICAL) {
  test("AGENTS.md states the canonical " + rule + " rule: " + pattern.source.slice(0, 50), () => {
    assert.match(agents.text.replace(/\s+/g, " "), pattern, "AGENTS.md no longer states the canonical " + rule + " rule");
  });
}

test("CONTRIBUTING.md says to merge main and never rebase", () => {
  const contributing = sources.find((s) => s.path === "CONTRIBUTING.md").text.replace(/\s+/g, " ");
  assert.match(contributing, /merges `main` \(never rebases\)/);
  assert.match(contributing, /Never force-push\./);
});

// The detector itself must catch drift and allow explicit prohibitions.
const SAMPLES = {
  "no-reruns": {
    flagged: ["If a check fails, rerun the failed job.", "Ask CI to re-run the workflow.", "Post a rerun-request: comment to retry.", "Use Re-run failed jobs in the Actions UI."],
    allowed: ["Never rerun a failed GitHub Actions job.", "Failed jobs are never retried or rerun.", "It resolves the conflicts, re-runs the affected tests locally, pushes.", "a title or body edit re-runs only enforce-rules.", "declines every rerun-request: (no reruns at all).", "Follow the [CI rerun policy](AGENTS.md#ci-rerun-policy)."],
  },
  "merge-main-not-rebase-or-force-push": {
    flagged: ["Rebase your branch onto main.", "Then git rebase origin/main.", "Force-push the branch.", "git push --force origin branch"],
    allowed: ["fixes, merges main (never rebases), pushes", "Never force-push.", "push without force using the expected tip."],
  },
  "ready-anytime": {
    flagged: ["All four mandatory checks must pass before it is marked ready for review or merged.", "Wait for CI to be green before marking the PR ready.", "Mark the PR ready only after all checks pass."],
    allowed: ["mark it ready for review the first time directly, with no claim and no CI wait.", "Before merging, all four mandatory checks must pass.", "must pass on the latest head before it is reviewed or merged.", "Before merging a pull request (marking ready doesn't need it), find a successful run."],
  },
  "agent-role-names": {
    flagged: ["The CI bot admits ready PRs.", "The Build bot fixes it.", "The Review bot reviews.", "The Code Review bot approves.", "Author Bot", "Maintainer bot"],
    allowed: ["Lifecycle-Owner: jayeshVenkat (grok-bot)", "[CI](docs/bots/maintainer/ci.md)", "the bot communication MCP", "CI Agent (Maintainer)"],
  },
};

for (const rule of RULES) {
  test("the " + rule.id + " detector catches drift and allows prohibitions", () => {
    const sample = SAMPLES[rule.id];
    for (const text of sample.flagged) assert.ok(findContradictions(rule, text).length > 0, "should flag: " + text);
    for (const text of sample.allowed) assert.deepEqual(findContradictions(rule, text), [], "should allow: " + text);
  });
}
