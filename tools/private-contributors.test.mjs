// Feedback #183: Private Contributors model validation, sorting, and Developer menu wiring.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canPromoteContributor,
  contributorRoleLabel,
  isMaintainerRole,
  normalizeGithubLogin,
  sortContributors,
  summarizeContributors,
  upsertContributor,
  validateGithubLogin,
} from "../client/src/dev/privateContributorsModel.ts";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("normalizeGithubLogin strips whitespace and optional leading @", () => {
  assert.equal(normalizeGithubLogin("  @octo-cat  "), "octo-cat");
  assert.equal(normalizeGithubLogin("jayeshVenkat"), "jayeshVenkat");
});

test("validateGithubLogin accepts valid GitHub handles and rejects invalid ones", () => {
  for (const good of ["a", "jayeshVenkat", "octo-cat", "@y3shw8nth", "a".repeat(39)]) {
    const res = validateGithubLogin(good);
    assert.equal(res.error, null, good);
    assert.ok(res.normalized.length >= 1);
  }
  for (const bad of ["", "   ", "@", "-lead", "trail-", "double--dash", "with space", "a".repeat(40)]) {
    const res = validateGithubLogin(bad);
    assert.ok(res.error, "Expected error for: " + bad);
  }
});

test("sortContributors and upsertContributor keep active before revoked and maintainers first", () => {
  const base = [
    { id: 3, github_login: "y3shw8nth", display_name: null, role: "contributor", auto_merge_enabled: true, status: "revoked", note: null, added_by: "system", created_at: null, updated_at: null, revoked_at: "2026-12-27T00:00:00Z", is_protected: false },
    { id: 2, github_login: "vsundramurthy", display_name: null, role: "contributor", auto_merge_enabled: true, status: "active", note: null, added_by: "system", created_at: null, updated_at: null, revoked_at: null, is_protected: false },
    { id: 1, github_login: "jayeshVenkat", display_name: null, role: "owner", auto_merge_enabled: true, status: "active", note: null, added_by: "system", created_at: null, updated_at: null, revoked_at: null, is_protected: true },
  ];
  assert.equal(canPromoteContributor(base[0]), false, "revoked contributors cannot be promoted");
  assert.equal(canPromoteContributor(base[1]), true, "active contributor can be promoted");
  assert.equal(canPromoteContributor(base[2]), false, "existing owner is protected");
  assert.equal(canPromoteContributor({ ...base[1], is_protected: true }), false);
  const sorted = sortContributors(base);
  assert.deepEqual(sorted.map((c) => c.github_login), ["jayeshVenkat", "vsundramurthy", "y3shw8nth"]);
  assert.deepEqual(summarizeContributors(sorted), { total: 3, active: 2, revoked: 1 });

  const updated = upsertContributor(sorted, { ...base[0], status: "active", revoked_at: null });
  assert.deepEqual(summarizeContributors(updated), { total: 3, active: 3, revoked: 0 });
});

test("Developer menu labels the entry Private Contributors and page heading matches", async () => {
  const tools = read("client/src/dev/DeveloperTools.tsx");
  const page = read("client/src/dev/PrivateContributorsPage.web.tsx");
  assert.ok(tools.includes('label: "Private Contributors"'));
  assert.ok(page.includes("<h1>Private Contributors</h1>"));
  // Cover pagination, exact case-insensitive ownership, actor grouping and deduplication.
  const { collectContributionActivity, summarizeContributorActivity } = await import("../client/src/dev/contributorActivityModel.ts");
  const item = (feedback_id, owner_login, actor, stage, pr_number) => ({ feedback_id, owner_login, actor, stage, pr_number });
  const all = [item(1,"Alice","chatgpt","pr_draft",4), item(2,"alice","claude","closed",5),
    item(3,"Bob","chatgpt","pr_ready",6), item(4,"ALICE",null,"in_progress",null),
    item(5,null,"chatgpt","open",null), item(6,"Alice","chatgpt","post_merge",4)];
  const pages = [];
  const result = await collectContributionActivity(async offset => {
    pages.push(offset);
    return { total: all.length, rows: all.slice(offset,offset+2), github_status: "ok", github_complete: true };
  });
  assert.deepEqual(pages, [0,2,4]);
  assert.equal(result.complete,true);
  assert.equal(result.githubCurrent,true);
  const summary = summarizeContributorActivity(result.rows,"aLiCe");
  assert.deepEqual(summary.rows.map(r => r.feedback_id), [6,4,2,1]);
  assert.deepEqual(summary.stages, {post_merge:1,in_progress:1,closed:1,pr_draft:1});
  assert.deepEqual(summary.actors, [{actor:"chatgpt",total:2},{actor:"claude",total:1},{actor:"Unattributed",total:1}]);
  assert.equal(summary.linkedPrs,2);
  assert.equal(summarizeContributorActivity(result.rows,"unrelated").rows.length,0);
  const incomplete = await collectContributionActivity(async offset => ({
    total: 3, rows: offset ? [all[0]] : all.slice(0,2), github_status: "stale", github_complete: false,
  }));
  assert.equal(incomplete.complete,false);
  assert.equal(incomplete.githubCurrent,false);
  assert.equal(incomplete.rows.length,2);
  assert.match(page,/listGitWorkflow\(apiBase, token, null, offset, controller.signal, ""\)/);
  assert.match(page,/Contribution data is incomplete/);
});

test("Private Contributors displays legacy and current maintainer roles as Maintainer", () => {
  assert.equal(contributorRoleLabel("owner"), "Maintainer");
  assert.equal(contributorRoleLabel("maintainer"), "Maintainer");
  assert.equal(contributorRoleLabel("contributor"), "Contributor");
  assert.equal(isMaintainerRole("owner"), true);
  assert.equal(isMaintainerRole("maintainer"), true);
  assert.equal(isMaintainerRole("contributor"), false);

  const item = (github_login, role) => ({ github_login, role, status: "active", is_protected: false });
  const sorted = sortContributors([
    item("alice", "contributor"),
    item("zara", "owner"),
    item("bob", "maintainer"),
    item("zed", "contributor"),
  ]);
  assert.deepEqual(sorted.map((c) => c.github_login), ["bob", "zara", "alice", "zed"]);

  const page = read("client/src/dev/PrivateContributorsPage.web.tsx");
  assert.ok(page.includes("{contributorRoleLabel(item.role)}"));
  assert.ok(page.includes('updateContributor(apiBase, token, item.github_login, { role: "maintainer" })'));
  assert.ok(page.includes("Confirm maintainer promotion for @"));
  assert.ok(page.includes("Maintainers cannot be revoked or demoted"));
  assert.doesNotMatch(page, /\bOwners?\b/);
});
