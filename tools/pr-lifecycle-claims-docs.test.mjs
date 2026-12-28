import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const HEADING = "## Atomic PR lifecycle job claims";
const DOCS = [
  "AGENTS.md",
  "CONTRIBUTING.md",
  "docs/feedback-mcp.md",
  "docs/CHATGPT_SCHEDULER_SETUP.md",
];

function read(doc) {
  return readFileSync(resolve(root, doc), "utf8");
}

function section(doc) {
  const text = read(doc);
  const start = text.indexOf(HEADING);
  assert.ok(start >= 0, doc + " needs the section \"" + HEADING + "\"");
  assert.equal(text.indexOf(HEADING, start + 1), -1, doc + " should contain the section only once");
  const rest = text.slice(start + HEADING.length);
  const end = rest.search(/\n## /);
  // Collapse wrapping so phrases can be matched across line breaks.
  return (end >= 0 ? rest.slice(0, end) : rest).replace(/\s+/g, " ");
}

function slug(heading) {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .trim()
    .replace(/ /g, "-");
}

const CONTRACT = [
  ["names the atomic PostgreSQL pr_lifecycle_jobs claims", /atomic PostgreSQL PR lifecycle jobs \(`pr_lifecycle_jobs`\)/],
  ["covers every bot, assistant, scheduler and human contributor", /Every bot, AI assistant, automated scheduler and human contributor|every scheduler, whether the local primary/],
  ["names Claude, ChatGPT, Gemini and Grok Bot", /Claude, ChatGPT, Gemini, Grok Bot/],
  ["requires claiming ready_for_review with claim_pr_job before marking ready", /before marking (it|the draft pull request) ready for review, (the worker|the scheduler) MUST atomically claim the `ready_for_review` job with `claim_pr_job`/],
  ["requires the four mandatory checks before the ready claim", /`enforce-rules`, `security`, `game-performance` and `watchdog`/],
  ["requires claiming post_merge_verification before verification and closure", /MUST atomically claim the `post_merge_verification` job with `claim_pr_job`/],
  ["ties the post-merge claim to closing with close_feedback", /closing the linked feedback item with `close_feedback` \(`status: "closed"`\)/],
  ["names the action lock and completion tools", /`begin_pr_action`[\s\S]*`finish_pr_action`[\s\S]*`complete_pr_job`/],
  ["names renewal and the verified retry", /`renew_pr_claim`[\s\S]*`retry_pr_action`/],
  ["fails closed when coordination is unavailable", /do not mark (the pull request|it) ready( for review)? and do not close the feedback item/],
  ["states PR bodies do not need a claim ID", /PR bodies do not need a claim ID/],
  ["keeps the Feedback and Lifecycle-Owner lines", /`Feedback: #<id>`[\s\S]*`Lifecycle-Owner: <github_login> \(<actor>\)`/],
  ["links the lifecycle claims protocol", /\[PR lifecycle coordination through MCP\]\((docs\/)?pr-lifecycle-claims\.md\)/],
];

for (const doc of DOCS) {
  for (const [name, pattern] of CONTRACT) {
    test(doc + " lifecycle-claims contract: " + name, () => {
      assert.match(section(doc), pattern, doc + " is missing: " + name);
    });
  }

  test(doc + " lifecycle-claims section links resolve", () => {
    const body = section(doc);
    const links = [...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
    assert.ok(links.length > 0, doc + " lifecycle-claims section should link the protocol");
    for (const link of links) {
      if (/^(https?:|mailto:)/.test(link)) continue;
      const [target, anchor] = link.split("#");
      const file = target ? resolve(root, dirname(doc), target) : resolve(root, doc);
      assert.ok(existsSync(file), doc + " has a broken link: " + link);
      if (anchor) {
        const headings = [...readFileSync(file, "utf8").matchAll(/^#+\s+(.*)$/gm)].map((m) => slug(m[1]));
        assert.ok(headings.includes(anchor), doc + " has a broken anchor: " + link);
      }
    }
  });
}

test("AGENTS.md and CONTRIBUTING.md point their workflow steps at the lifecycle-claims section", () => {
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md"]) {
    const text = read(doc).replace(/\s+/g, " ");
    assert.match(text, /atomically claim(ing)? the `ready_for_review` lifecycle job/, doc + " should mention the ready_for_review claim in its workflow");
    assert.match(text, /atomically claim(ing)? the `post_merge_verification` lifecycle job/, doc + " should mention the post_merge_verification claim in its workflow");
    assert.ok(text.includes("](#atomic-pr-lifecycle-job-claims)"), doc + " should link #atomic-pr-lifecycle-job-claims");
  }
});

test("scheduler copy-ready prompts require both lifecycle claims", () => {
  const text = read("docs/CHATGPT_SCHEDULER_SETUP.md");
  const prompts = [...text.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\s+/g, " "));
  const lifecycle = prompts.filter((p) => p.includes("scheduler for Game Arena pull request lifecycle work"));
  assert.equal(lifecycle.length, 2, "expected the local primary and cloud standby prompts");
  for (const p of lifecycle) {
    assert.match(p, /atomically claim the ready_for_review lifecycle job with claim_pr_job before marking it ready/);
    assert.match(p, /atomically claim the post_merge_verification lifecycle job with claim_pr_job/);
  }
});

test("documented lifecycle tool names exist in the Feedback MCP", () => {
  const source = read("backend/app/pr_lifecycle.py");
  const defined = new Set([...source.matchAll(/_tool\("([a-z_]+)"/g)].map((m) => m[1]));
  assert.ok(defined.size > 0, "no lifecycle tools found");
  for (const doc of DOCS) {
    const body = section(doc);
    for (const name of body.matchAll(/`((?:list|get|claim|renew|release|complete|begin|finish|retry)_pr_(?:job|jobs|claim|action))`/g)) {
      assert.ok(defined.has(name[1]), doc + " documents unknown lifecycle tool " + name[1]);
    }
  }
  for (const required of ["claim_pr_job", "renew_pr_claim", "begin_pr_action", "finish_pr_action", "retry_pr_action", "complete_pr_job"]) {
    assert.ok(defined.has(required), "MCP is missing " + required);
  }
});

test("the lifecycle claims protocol guide still exists", () => {
  assert.ok(existsSync(resolve(root, "docs/pr-lifecycle-claims.md")));
  assert.match(read("docs/pr-lifecycle-claims.md"), /`ready_for_review`/);
  assert.match(read("docs/pr-lifecycle-claims.md"), /`post_merge_verification`/);
});
