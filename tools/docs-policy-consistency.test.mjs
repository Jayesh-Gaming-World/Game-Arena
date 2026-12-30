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
  const files = ["AGENTS.md", "CONTRIBUTING.md", "CLAUDE.md", "docs/ci.md", ...walk("docs/agents")];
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

// Text around a match, limited to its own clause so an unrelated negation
// (for example "If the check does not pass, rerun the failed job.") does not
// excuse the action.
const NEGATIVE = String.raw`(?:never|not|no|cannot|can't|don't|doesn't|didn't|won't|shouldn't|mustn't|isn't|aren't|without|declines?|declined|refuses?|refused|rejects?|rejected|avoids?|forbid|prohibits?)`;
const hasNegative = text => new RegExp("\\b" + NEGATIVE + "\\b", "i").test(text);
const straight = text => text.replace(/[’‘]/g, "'");
const SUBORDINATE = /^\s*(?:-\s*)?(?:if|when|whenever|unless|once|after|before|because|while|as|although)\b/i;

function clauseBefore(flat, start) {
  const before = straight(flat.slice(Math.max(0, start - 200), start));
  let cut = 0;
  for (const m of before.matchAll(/[.!?;:|()](?=\s|$)|\b(?:but|however|otherwise|then)\b/gi)) {
    cut = m.index + m[0].length;
  }
  const segments = before.slice(cut).split(",");
  let scope = segments.pop();
  // A negated list ("Never writes code, reruns jobs, or ...") carries its
  // negation into the following items. A conditional clause does not.
  while (segments.length && !hasNegative(scope)) {
    const prev = segments[segments.length - 1];
    if (SUBORDINATE.test(prev)) break;
    const earlier = segments.some(s => hasNegative(s) && !SUBORDINATE.test(s));
    if (!earlier) break;
    segments.pop();
    scope = prev + "," + scope;
  }
  return scope;
}

function clauseAfter(flat, m) {
  const rest = straight(flat.slice(m.index + m[0].length, m.index + m[0].length + 140));
  return rest.split(/[.!?;,|()](?:\s|$)|\s+(?:but|however|then|otherwise)\s+/i)[0];
}

// True when a prohibition before or after the phrase applies to that phrase.
function prohibited(flat, m) {
  const before = clauseBefore(flat, m.index);
  if (/\b(?:instead\s+of|rather\s+than)\s+(?:(?:git|a|an|the|any|using|doing|requesting|asking\s+for)\s+)*$/i.test(before)) return true;
  const matches = [...before.matchAll(new RegExp("\\b" + NEGATIVE + "\\b", "gi"))];
  if (matches.length) {
    const last = matches[matches.length - 1];
    const between = before.slice(last.index + last[0].length);
    // A new instruction joined by "and" or "or" may still belong to a negated
    // list, but a later conditional ("do not ..., if") ends the negation's scope.
    if (!/\b(?:if|unless|because)\b/i.test(between)) {
      // Double negation permits the action: "Do not forbid rebasing".
      const prior = before.slice(0, last.index);
      if (!(/^(?:avoid|avoids|forbid|prohibits?|declines?|refuses?|rejects?)$/i.test(last[0]) && /\b(?:not|don't|never|do\s+not)\s*$/i.test(prior))) {
        return true;
      }
    }
  }
  const after = clauseAfter(flat, m);
  // Do not borrow a prohibition from a later coordinated action.
  const tail = after.split(/\s+and\s+/i)[0];
  return /^\s*(?:[\w-]+\s+){0,10}?(?:(?:is|are|was|were|will\s+be|must\s+be|shall\s+be|should\s+be)\s+(?:(?:strictly|always|also)\s+)*(?:forbidden|prohibited|banned|disallowed|not\s+allowed|not\s+permitted|not\s+required|not\s+needed|not\s+necessary|unnecessary|never\s+allowed|never\s+permitted|never\s+required)|(?:is|are)\s+never\s+\w+|(?:must|should|may)\s+not\s+(?:be\s+)?\w+)/i.test(tail);
}

export const RULES = [
  {
    id: "no-reruns",
    // Asking for, allowing or performing a CI rerun.
    patterns: [
      /\bre-?runs?\b/gi,
      /\bre-?running\b/gi,
    ],
    allowed: (flat, m) => {
      const before = straight(flat.slice(Math.max(0, m.index - 160), m.index)).split(/[.!?;:|()](?:\s|$)/).pop();
      const after = flat.slice(m.index, m.index + 60);
      if (prohibited(flat, m)) return true;
      // "CI rerun policy" names the policy; it does not ask for a rerun.
      if (/^re-?run policy/i.test(after)) return true;
      // rerun-request: comments are the thing CI declines.
      if (/^rerun-request/i.test(after)) {
        const sentence = flat.slice(m.index).split(/\.\s/)[0];
        if (/^rerun-request:?\s+comments?\s*:\s*declin\w*/i.test(sentence)) return true;
      }
      // GitHub automatically starts enforce-rules when a review is submitted or dismissed.
      const prefix = flat.slice(Math.max(0, m.index - 20), m.index).split(String.fromCharCode(96)).join("").split("*").join("");
      const suffix = flat.slice(m.index, m.index + 160).split(String.fromCharCode(96)).join("").split("*").join("");
      if (/\b(?:the check|enforce-rules)\s+$/i.test(prefix)
          && /^re-?runs (?:in the separate \.github\/workflows\/enforce-rules-review\.yml workflow )?when a review is submitted or dismissed\b/i.test(suffix)) return true;
      // Running tests again on your own machine is not a CI rerun.
      if (/^re-?run\w*\s+(?:the\s+)?(?:[\w-]+\s+){0,3}tests?\s+locally\b/i.test(after)) return true;
      if (/^re-?run\w*\s+(?:the\s+)?local\s+tests?\b/i.test(after)) return true;
      // GitHub itself re-running a workflow on an event is a description, not a request.
      if (/^re-?runs\b/i.test(after) && /\b(?:edit|edited|edits|title or body)\b/i.test(before)) return true;
      return false;
    },
  },
  {
    id: "merge-main-not-rebase-or-force-push",
    patterns: [/\brebas(?:e|es|ed|ing)\b/gi, /\bforce[- ]push(?:es|ed|ing)?\b/gi, /\bpush\s+(?:--force|-f)\b/gi, /--force-with-lease\b/gi],
    allowed: (flat, m) => prohibited(flat, m),
  },
  {
    id: "ready-anytime",
    // Requiring checks to pass, or CI to be green, before a PR is marked ready.
    patterns: [
      /\b(?:must|should|need(?:s)? to|have to|has to)\s+(?:all\s+)?(?:pass|be green|succeed)\b[^.;|]{0,80}?\bbefore\b[^.;|]{0,60}?\b(?:marked|marking|mark)\b[^.;|]{0,20}?\bready\b/gi,
      /\bbefore\b[^.;|]{0,30}?\b(?:marked|marking)\b[^.;|]{0,20}?\bready\b[^.;|]{0,60}?\b(?:checks?|CI)\b[^.;|]{0,30}?\b(?:must|should|need)/gi,
      /\b(?:wait|waits|waiting)\s+(?:for|until)\s+(?:CI|the checks|checks|all checks)\b[^.;|]{0,40}?\bbefore\b[^.;|]{0,30}?\bready\b/gi,
      /\bmark(?:s|ed|ing)?\b[^.;|]{0,30}?\bready\b[^.;|]{0,20}?\b(?:only\s+)?(?:after|once|when)\s+(?:CI|all checks|the checks|checks|every check)\b[^.;|]{0,30}?\b(?:pass|green|succeed)/gi,
      // Keeping a PR in draft until CI passes is the same wait, worded from the draft side.
      /\b(?:keep|keeps|kept|stay|stays|remain|remains|leave|leaves|left)\b[^.;|]{0,40}?\bdraft\b[^.;|]{0,40}?\buntil\b[^.;|]{0,60}?\b(?:CI|checks?)\b[^.;|]{0,30}?\b(?:pass(?:es)?|green|succeed)/gi,
      // "Do not mark the PR ready until all checks pass" delays readiness on CI.
      /\b(?:do not|don't|never|must not|should not)\s+mark\b[^.;|]{0,30}?\bready\b[^.;|]{0,20}?\buntil\b[^.;|]{0,60}?\b(?:CI|checks?)\b[^.;|]{0,30}?\b(?:pass(?:es)?|green|succeed)/gi,
    ],
    allowed: (flat, m) => {
      if (prohibited(flat, m)) return true;
      const text = straight(m[0]);
      return /\b(?:do\s+not|don't|does\s+not|doesn't|never|no\s+need\s+to|without)\s+(?:need\s+to\s+|have\s+to\s+)?(?:wait|waiting|pass|be\s+green|succeed)\b/i.test(text)
        || /\b(?:wait|waits|waiting|pass|be\s+green|succeed)\b[^.;|]{0,160}?\b(?:is|are)\s+not\s+(?:required|needed|necessary)\b/i.test(text);
    },
  },
  {
    id: "agent-role-names",
    // Role names use "Agent" (Build Agent, CI Agent, Code Review Agent), not "bot".
    patterns: [/\b(?:CI|Build|Review|Code[- ]Review|Author|Maintainer|Contributor|Admin)[- ]bots?\b/gi],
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
// Known temporary exception: CLAUDE.md still has this one outdated sentence.
// The proposed CLAUDE.md correction is handled in a separate maintainer pull
// request. Remove this exception when that correction lands. Until then, only
// this single occurrence in CLAUDE.md is exempt; every other hit still fails.
const KNOWN_CLAUDE_SENTENCE = "All four mandatory checks and every selected path-scoped check that runs on a pull request must pass before it is marked ready for review or merged.";

function findSourceContradictions(rule, src) {
  let text = src.text;
  if (src.path === "CLAUDE.md" && rule.id === "ready-anytime") {
    const known = new RegExp(KNOWN_CLAUDE_SENTENCE.split(" ").join("\\s+"));
    text = text.replace(known, m => m.replace(/[^\n]/g, " "));
  }
  return findContradictions(rule, text);
}

const sources = loadSources();
const agents = sources.find((s) => s.path === SOURCE_OF_TRUTH);

test("the policy sources under test are all present", () => {
  const paths = sources.map((s) => s.path);
  for (const required of ["AGENTS.md", "CONTRIBUTING.md", "CLAUDE.md", "docs/ci.md", "docs/agents/maintainer/ci.md", "docs/agents/maintainer/code-review.md"]) {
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
      const hits = findSourceContradictions(rule, src);
      assert.deepEqual(hits.map((h) => src.path + ":" + h.line + " \"" + h.excerpt.trim() + "\""), [], src.path + " contradicts the " + rule.id + " rule");
    });
  }
}

// Canonical rules may be worded differently as long as the meaning is the same.
const plain = text => collapse(text).flat.replace(/[’‘]/g, "'");

// True when some occurrence of the action is explicitly prohibited in the text.
function statesProhibition(text, action) {
  const { flat } = collapse(text);
  for (const m of flat.matchAll(action)) {
    if (prohibited(flat, m)) return true;
  }
  return false;
}

const forbidsForcePush = text => statesProhibition(text, /\bforce[- ]push(?:es|ed|ing)?\b/gi);

const CANONICAL = [
  ["no-reruns", "failed GitHub Actions jobs are never rerun", text => {
    const p = plain(text);
    return statesProhibition(text, /\bre-?runs?\b|\bre-?running\b/gi)
      && /GitHub Actions|CI|jobs/i.test(p);
  }],
  ["no-reruns", "rerun requests are declined or no reruns are allowed", text => {
    const p = plain(text);
    return /\b(?:declin\w*|refus\w*|reject\w*|ignore\w*)\b[^.;]{0,40}\bre-?run-?request/i.test(p)
      || /\bre-?run-?requests?\b[^.;]{0,60}\b(?:declin\w*|refus\w*|reject\w*|not allowed|forbidden|prohibited|banned)\b/i.test(p)
      || /\bno re-?runs at all\b/i.test(p)
      || /\b(?:never|do not|don't)\s+(?:request|ask for)\s+(?:a\s+)?re-?runs?\b/i.test(p)
      || /\bre-?runs?\b[^.;]{0,30}\b(?:is|are)\s+(?:(?:strictly|always)\s+)?(?:forbidden|prohibited|banned|disallowed|not allowed|not permitted)/i.test(p);
  }],
  ["merge-main-not-rebase-or-force-push", "force pushes are forbidden", forbidsForcePush],
  ["ready-anytime", "a finished PR is marked ready without waiting for CI", text => {
    const p = plain(text);
    return /\bmark(?:s|ed)?\b[^.;|]{0,80}\bready\b[^|]{0,100}?\b(?:no CI wait|without waiting for CI|without waiting for (?:the )?checks|before CI|CI does not need to be green)/i.test(p)
      || /\b(?:don't|do not|never|no need to)\s+(?:need\s+to\s+)?wait(?:ing)? for (?:CI|(?:the )?checks)\b[^.;]{0,60}\bmark(?:ing)?\b[^.;]{0,40}\bready\b/i.test(p)
      || /\bnever wait for a ci-green note\b/i.test(p);
  }],
  ["agent-role-names", "Build Agent", text => /\bBuild Agent\b/.test(plain(text))],
  ["agent-role-names", "CI Agent", text => /\bCI Agent\b/.test(plain(text))],
  ["agent-role-names", "Code Review Agent", text => /\bCode Review Agent\b/.test(plain(text))],
];

const CONTRIBUTING_CANONICAL = [
  ["merges main instead of rebasing", text =>
    /\bmerg(?:e|es|ed|ing)\b[^.;|]{0,40}\bmain\b/i.test(plain(text))
    && statesProhibition(text, /\brebas(?:e|es|ed|ing)\b/gi)],
  ["force pushes are forbidden", forbidsForcePush],
];

for (const [rule, name, holds] of CANONICAL) {
  test("AGENTS.md states the canonical " + rule + " rule: " + name, () => {
    assert.ok(holds(agents.text), "AGENTS.md no longer states the canonical " + rule + " rule: " + name);
  });
}

test("CONTRIBUTING.md says to merge main and never rebase", () => {
  const contributing = sources.find(s => s.path === "CONTRIBUTING.md").text;
  for (const [name, holds] of CONTRIBUTING_CANONICAL) {
    assert.ok(holds(contributing), "CONTRIBUTING.md should state: " + name);
  }
});

test("canonical checks accept equivalent wording and fail when the rule is missing", () => {
  const rewordedAgents = agents.text.replace("Never force-push or discard local work.", "Do not force-push or discard local work.");
  assert.ok(forbidsForcePush(rewordedAgents));
  for (const text of ["Do not force-push.", "Force-pushing is forbidden.", "Force pushes are not allowed."]) assert.ok(forbidsForcePush(text), text);
  assert.equal(forbidsForcePush("Force-push the branch."), false);

  const contributing = sources.find(s => s.path === "CONTRIBUTING.md").text;
  assert.ok(forbidsForcePush(contributing.replace("Never force-push.", "Do not force-push.")));
  const alternative = "Merge main instead of rebasing your branch. Do not force-push.";
  for (const [name, holds] of CONTRIBUTING_CANONICAL) assert.ok(holds(alternative), name);
  assert.equal(CONTRIBUTING_CANONICAL[0][1]("Rebase your branch onto main."), false);

  for (const [, name, holds] of CANONICAL.filter(([rule]) => rule === "no-reruns")) {
    assert.ok(holds("GitHub Actions reruns are not allowed under any circumstances."), name);
  }
  const ready = CANONICAL.find(([rule]) => rule === "ready-anytime")[2];
  assert.ok(ready("Don't wait for CI before marking the PR ready."));
  assert.ok(ready("You don't need to wait for CI before marking the PR ready."));
  assert.equal(ready("All checks must pass before it is marked ready."), false);
});

// The detector itself must catch drift and allow explicit prohibitions.
const SAMPLES = {
  "no-reruns": {
    flagged: ["If the check does not pass, rerun the failed job.", "Rerun enforce-rules when a review is submitted or dismissed.", "`enforce-rules` re-runs when a review is submitted or dismissed, and rerun the failed job.", "Reruns are allowed for infrastructure failures.", "Reruns are not forbidden.", "If a check fails, rerun the failed job.", "Ask CI to re-run the workflow.", "Post a rerun-request: comment to retry.", "Use Re-run failed jobs in the Actions UI."],
    allowed: ["Reruns are not allowed under any circumstances.", "Rerunning failed CI jobs is forbidden.", "Never rerun a failed GitHub Actions job.", "Failed jobs are never retried or rerun.", "It resolves the conflicts, re-runs the affected tests locally, pushes.", "a title or body edit re-runs only enforce-rules.", "The check re-runs in the separate `.github/workflows/enforce-rules-review.yml` workflow when a review is submitted or dismissed.", "`enforce-rules` re-runs when a review is submitted or dismissed.", "declines every rerun-request: (no reruns at all).", "Follow the [CI rerun policy](AGENTS.md#ci-rerun-policy)."],
  },
  "merge-main-not-rebase-or-force-push": {
    flagged: ["If the branch is not up to date, rebase it onto main.", "Rebase your branch instead of merging main.", "Rebase your branch onto main.", "Then git rebase origin/main.", "Force-push the branch.", "git push --force origin branch"],
    allowed: ["Merge main instead of rebasing your branch.", "Force-pushing is forbidden.", "Do not force-push.", "Do not force-push or discard local work.", "fixes, merges main (never rebases), pushes", "Never force-push.", "push without force using the expected tip."],
  },
  "ready-anytime": {
    flagged: ["If the PR is not a draft, wait for CI before marking the PR ready.", "All four mandatory checks must pass before it is marked ready for review or merged.", "Wait for CI to be green before marking the PR ready.", "Mark the PR ready only after all checks pass.", "Keep the PR in draft until all four mandatory checks pass, then mark it ready.", "Keep the pull request as a draft until CI is green, then mark it ready for review.", "The PR should stay draft until checks are green.", "Do not mark the PR ready until all checks pass."],
    allowed: ["Don't wait for CI before marking the PR ready.", "You don't need to wait for CI before marking the PR ready.", "Waiting for CI before marking the PR ready is not required.", "mark it ready for review the first time directly, with no claim and no CI wait.", "Before merging, all four mandatory checks must pass.", "must pass on the latest head before it is reviewed or merged.", "Before merging a pull request (marking ready doesn't need it), find a successful run.", "Keep the PR in draft until the fix is pushed, then mark it ready.", "Leave the PR in draft until review changes are addressed."],
  },
  "agent-role-names": {
    flagged: ["The CI bot admits ready PRs.", "The Build bot fixes it.", "The Review bot reviews.", "The Code Review bot approves.", "Author Bot", "Maintainer bot"],
    allowed: ["Lifecycle-Owner: jayeshVenkat (grok-bot)", "[CI](docs/agents/maintainer/ci.md)", "the bot communication MCP", "CI Agent (Maintainer)"],
  },
};

for (const rule of RULES) {
  test("the " + rule.id + " detector catches drift and allows prohibitions", () => {
    const sample = SAMPLES[rule.id];
    for (const text of sample.flagged) assert.ok(findContradictions(rule, text).length > 0, "should flag: " + text);
    for (const text of sample.allowed) assert.deepEqual(findContradictions(rule, text), [], "should allow: " + text);
  });
}

test("the known CLAUDE.md exception covers only one existing sentence", () => {
  const rule = RULES.find(r => r.id === "ready-anytime");
  const known = KNOWN_CLAUDE_SENTENCE.replace(" must pass", " must\npass");
  assert.equal(findContradictions(rule, known).length, 1);
  assert.deepEqual(findSourceContradictions(rule, { path: "CLAUDE.md", text: known }), []);

  const duplicate = findSourceContradictions(rule, { path: "CLAUDE.md", text: known + "\n" + KNOWN_CLAUDE_SENTENCE });
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0].line, 3);

  const other = known + "\nWait for CI to be green before marking the PR ready.";
  const hits = findSourceContradictions(rule, { path: "CLAUDE.md", text: other });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 3);

  assert.equal(findSourceContradictions(rule, { path: "CONTRIBUTING.md", text: known }).length, 1);
});
