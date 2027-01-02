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
  ["covers every agent, assistant, scheduler and human contributor", /Every agent, AI assistant, automated scheduler and human contributor|every scheduler, whether the local primary/],
  ["names Claude, ChatGPT, Gemini and Maintainer Agent", /Claude, ChatGPT, Gemini, Maintainer Agent/],
  ["claims the first draft and hands off without waiting on CI", /Claim `draft_build` with `claim_pr_job`.*queue `review_requested` without waiting for CI/],
  ["requires claiming address_ci_failures with claim_pr_job in stage 4 before fixing", /In stage 4 \(Fix\), after the pull request is converted back to draft for a failed check, a merge conflict or a review send-back, and before fixing it, (the worker|the scheduler) MUST atomically claim the `address_ci_failures` job with `claim_pr_job` \(`job_type: "address_ci_failures"`\)/],
  ["marks ready in stage 4 with the mark_ready action", /`begin_pr_action` \(`action: "mark_ready"`\)/],
  ["requires claiming pr_review before reviewing", /`claim_pr_job` \(`job_type: "pr_review"`\)/],
  ["requires the four mandatory checks before merge", /A pull request is merged only after all four mandatory GitHub Actions checks \(`enforce-rules`, `security`, `game-performance` and `watchdog`\) and every selected path-scoped check pass on its current head\./],
  ["requires claiming post_merge_verification before verification and closure", /MUST atomically claim the `post_merge_verification` job with `claim_pr_job`/],
  ["ties the post-merge claim to closing with close_feedback", /closing the linked feedback item with `close_feedback` \(`status: "closed"`\)/],
  ["names the action lock and completion tools", /`begin_pr_action`[\s\S]*`finish_pr_action`[\s\S]*`complete_pr_job`/],
  ["names renewal and the verified retry", /`renew_pr_claim`[\s\S]*`retry_pr_action`/],
  ["fails closed when coordination is unavailable", /do not mark (the pull request|it) ready( for review)? and do not close the feedback item/],
  ["states PR bodies do not need a claim ID", /PR bodies do not need a claim ID/],
  ["keeps the Feedback and Lifecycle-Owner lines", /`` Feedback: `#<id>` ``[\s\S]*`Lifecycle-Owner: <github_login> \(<actor>\)`/],
  ["links the lifecycle claims protocol", /\[PR lifecycle coordination through MCP\]\((docs\/)?pr-lifecycle-claims\.md\)/],
];

for (const doc of DOCS) {
  for (const [name, pattern] of CONTRACT) {
    test(doc + " lifecycle-claims contract: " + name, () => {
      const expected = doc === "AGENTS.md" && name === "keeps the Feedback and Lifecycle-Owner lines"
        ? /(?:`` Feedback: `#<id>` ``|`Feedback: #<id>`)[\s\S]*`Lifecycle-Owner: <github_login> \(<actor>\)`/ : pattern;
      assert.match(section(doc), expected, doc + " is missing: " + name);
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
    assert.match(text, /atomically claim(ing)? the `address_ci_failures` lifecycle job/, doc + " should mention the address_ci_failures claim in its workflow");
    assert.match(text, /atomically claim(ing)? the `post_merge_verification` lifecycle job/, doc + " should mention the post_merge_verification claim in its workflow");
    assert.ok(text.includes("](#atomic-pr-lifecycle-job-claims)"), doc + " should link #atomic-pr-lifecycle-job-claims");
  }
});

test("scheduler copy-ready prompts require coordinated draft, repair, review, merge and validation", () => {
  const text = read("docs/CHATGPT_SCHEDULER_SETUP.md");
  const prompts = [...text.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\s+/g, " "));
  const lifecycle = prompts.filter((p) => p.includes("scheduler for Game Arena pull request lifecycle work"));
  assert.equal(lifecycle.length, 2, "expected the local primary and cloud standby prompts");
  for (const p of lifecycle) {
    assert.match(p, /claim draft_build using claim_pr_job and renew every two minutes/);
    assert.match(p, /mark ready without waiting for CI, verify, finish_pr_action and complete_pr_job to queue review_requested/);
    assert.match(p, /three-minute cooldown after claim expiry/);
    assert.match(p, /If the pull request is converted back to draft for a failure, conflict or review send-back, atomically claim the address_ci_failures lifecycle job with claim_pr_job \(job_type "address_ci_failures"\) before fixing it/);
    assert.match(p, /begin_pr_action \(job_type "address_ci_failures", action "mark_ready"\), mark it ready, finish_pr_action and complete_pr_job/);
    assert.match(p, /Code review claims pr_review with claim_pr_job \(job_type "pr_review"\) and CI claims pr_merge/);
    assert.match(p, /CI merges only after independent approval and after enforce-rules, security, game-performance, watchdog and every selected path-scoped check pass/);
    assert.match(p, /atomically claim the post_merge_verification lifecycle job with claim_pr_job \(job_type "post_merge_verification"\)/);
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
  assert.match(read("docs/pr-lifecycle-claims.md"), /`address_ci_failures`/);
  assert.match(read("docs/pr-lifecycle-claims.md"), /`post_merge_verification`/);
});

test("AGENTS.md, CONTRIBUTING.md and the lifecycle guide publish the same six-stage lifecycle", () => {
  const docs = ["AGENTS.md", "CONTRIBUTING.md", "docs/pr-lifecycle-claims.md"];
  const tables = docs.map((doc) => {
    const lines = read(doc).split("\n");
    const start = lines.indexOf("| # | Stage | Owner | Claim | Responsibility |");
    assert.ok(start >= 0, doc + " needs the six-stage table");
    const rows = lines.slice(start + 2, start + 8);
    assert.ok(!lines[start + 8]?.startsWith("|"), doc + " table should have exactly six stages");
    return rows;
  });
  assert.deepEqual(tables[1], tables[0], "CONTRIBUTING.md table must match AGENTS.md");
  assert.deepEqual(tables[2], tables[0], "docs/pr-lifecycle-claims.md table must match AGENTS.md");
  for (const doc of docs) assert.match(read(doc), /`validator_actor` and current\s+`claim_id`/);
  const rows = tables[0];
  assert.match(rows[0], /^\| 1 \| Build \| Build Agent \(Maintainer or Contributor\) \(`Lifecycle-Owner`\) \| `draft_build` \|/);
  assert.match(rows[0], /mark ready without waiting for CI.*`review_requested`/);
  assert.match(rows[1], /^\| 2 \| CI \| CI Agent \(Maintainer\) \| none \| Watch CI on ready PRs/);
  assert.match(rows[2], /^\| 3 \| Failure or conflict \| CI Agent \(Maintainer\) \| none \| On a failure, convert the PR to draft and post one note listing what failed\. CI Agent \(Maintainer\) moves every open PR that conflicts with `main` to draft, whatever state it is in\. CI Agent cancels its runs and converts it to draft\. CI Agent posts one `ci-conflict` note per head\. Once the PR is a draft, the owner's Build Agent merges `main` \(never rebases\), resolves the conflicts and marks the PR ready again\. \|$/);
  assert.match(rows[3], /^\| 4 \| Fix \| Build Agent \(Maintainer or Contributor\) \|.*`claim_pr_job` with `job_type: "address_ci_failures"`.*`begin_pr_action` with `job_type: "address_ci_failures"` and `action: "mark_ready"`/);
  assert.match(rows[4], /^\| 5 \| Review and merge \| Code Review Agent \(Maintainer\) reviews, CI Agent \(Maintainer\) merges \|.*`claim_pr_job` with `job_type: "pr_review"`/);
  assert.match(rows[5], /^\| 6 \| Post-merge verification \| Fixer or eligible maintainer \|.*`claim_pr_job` with `job_type: "post_merge_verification"`/);

  for (const doc of docs) {
    const text = read(doc).replace(/\s+/g, " ");
    const policyTarget = {
      "AGENTS.md": "#ci-rerun-policy-every-selected-check-must-pass",
      "CONTRIBUTING.md": "AGENTS.md#ci-rerun-policy-every-selected-check-must-pass",
      "docs/pr-lifecycle-claims.md": "../AGENTS.md#ci-rerun-policy-every-selected-check-must-pass",
    }[doc];
    assert.ok(text.includes('Never wait for a `ci-green` note. Review knowledge is optional. Follow the [CI rerun policy](' + policyTarget + ') and never push empty commits.'), doc);
  }

  const server = read("backend/app/pr_lifecycle.py");
  const jobs = server.match(/^JOB_TYPES\s*=.*$/m);
  assert.ok(jobs, "server should define JOB_TYPES");
  // Delegated exact-head pushes are stage-4 repair actions only. Keep the
  // original owner mark-ready action and the other scopes strictly bounded.
  assert.match(server, /^PUSH_REPAIR = "push_delegated_head"$/m);
  assert.match(server, /"address_ci_failures": \("convert_to_draft", "mark_ready", PUSH_REPAIR\),/);
  assert.match(server, /"pr_review": \(\),/);
  const cancel = server.match(/_tool\("cancel_pr_action",[\s\S]*?\n\s*\(\*PROOF, "action", "verified_not_applied"\)\)/);
  assert.ok(cancel, "delegated push cancellation requires the existing fencing proof and verified outcome");
  assert.match(cancel[0], /"action": _field\("string", const=PUSH_REPAIR\)/);
  assert.match(cancel[0], /"verified_not_applied": _field\("boolean", const=True,/);
  assert.match(server, /"post_merge_verification": \("mark_fixed", "sync_fork", "close_feedback"\)/);
  for (const job of ["address_ci_failures", "post_merge_verification", "pr_review"]) {
    assert.ok(server.includes('= "' + job + '"'), "server should define job type " + job);
  }
});

test("every link to the lifecycle-claims section resolves", () => {
  for (const doc of [...DOCS, "docs/pr-lifecycle-claims.md"]) {
    const links = [...read(doc).matchAll(/\]\(([^)\s]*#atomic-pr-lifecycle-job-claims)\)/g)];
    if (["AGENTS.md", "CONTRIBUTING.md"].includes(doc)) assert.ok(links.length > 0, doc + " should link to #atomic-pr-lifecycle-job-claims");
    for (const [, link] of links) {
      const [target, anchor] = link.split("#");
      const file = target ? resolve(root, dirname(doc), target) : resolve(root, doc);
      assert.ok(existsSync(file), doc + " has a broken link: " + link);
      const headings = [...readFileSync(file, "utf8").matchAll(/^#+\s+(.*)$/gm)].map((m) => slug(m[1]));
      assert.ok(headings.includes(anchor), doc + " has a broken anchor: " + link);
    }
  }
});

test("workflow documentation requires a draft lease and no CI wait before the first ready", () => {
  const docs = [...DOCS, "docs/pr-lifecycle-claims.md", "docs/ci.md", "docs/agent-hooks.md", "docs/PROJECT_SETUP_PLAYBOOK.md"];
  for (const doc of docs) {
    const text = read(doc).replace(/\s+/g, " ");
    assert.match(text, /`draft_build`/, doc);
    assert.doesNotMatch(text, /with(?:out any| no) claim|needs no claim|without a claim/i, doc);
    assert.doesNotMatch(text, /Claim `address_ci_failures` before marking a pull request ready/, doc);
    assert.doesNotMatch(text, /Before claiming `address_ci_failures`, marking a pull request ready/, doc);
    assert.doesNotMatch(text, /blocks ready for review and merge/, doc);
    assert.doesNotMatch(text, /Mark a pull request ready or merge it only after/, doc);
  }
});

test("the queue documents every claim, cooldown, recovery and independent review", () => {
  const guide = read("docs/pr-lifecycle-claims.md").replace(/\s+/g, " ");
  for (const [stage, job] of [
    ["draft", "draft_build"], ["change", "address_ci_failures"],
    ["review", "pr_review"], ["merge", "pr_merge"],
    ["validation", "post_merge_verification"],
  ]) {
    assert.ok(guide.includes("| `" + stage + "_requested` | `" + stage + "_in_progress` | `" + job + "`"));
  }
  for (const term of ["five-minute leases", "Renew every two minutes", "three-minute cooldown",
    "next_check_at", "last_checked_at", "list_dev_lifecycle_log", "follow_up_required",
    "independent review", "dropped", "validation_failed", "renew_distributed_merge"]) {
    assert.ok(guide.includes(term), "Missing queue instruction " + term);
  }
});
