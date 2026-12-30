import { test } from "node:test";
import assert from "node:assert/strict";
import { loadApproverConfig, approvingReviewers, resolveTrustedApprovers } from "./maintainer_approvers.mjs";

const HEAD = "a".repeat(40);
const rv = (login, state = "APPROVED", over = {}) => ({
  id: over.id ?? 1, state, commit_id: HEAD, submitted_at: over.submitted_at ?? "2026-12-29T20:00:00Z", user: { login },
});

function mockFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const hit = Object.entries(routes).find(([k]) => url.includes(k));
    const status = hit ? hit[1].status ?? 200 : 404;
    const body = hit ? hit[1].body ?? {} : { message: "Not Found" };
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      clone() { return this; },
      async text() { return JSON.stringify(body); },
      async json() { return body; },
    };
  };
  return { impl, calls };
}

const ctx = { repo: "Jayesh-Gaming-World/Game-Arena", token: "", api: "https://api.github.com" };

test("the committed approver config is valid and names no personal login", () => {
  const c = loadApproverConfig();
  assert.equal(c.source, "collaborator-permission");
  assert.deepEqual(c.collaboratorPermissions, ["admin", "maintain"]);
  assert.deepEqual(c.logins, []);
});

test("only reviewers whose latest decisive review is APPROVED are looked up", () => {
  const list = approvingReviewers([
    rv("one"),
    rv("two", "APPROVED", { id: 1 }),
    rv("two", "CHANGES_REQUESTED", { id: 2, submitted_at: "2026-12-29T21:00:00Z" }),
    rv("three", "APPROVED", { id: 1 }),
    rv("three", "COMMENTED", { id: 2, submitted_at: "2026-12-29T21:00:00Z" }),
    rv("four", "COMMENTED"),
  ]);
  assert.deepEqual(list.sort(), ["one", "three"]);
});

test("collaborator-permission source trusts admin and maintain, not write or non-collaborators", async () => {
  const { impl } = mockFetch({
    "/collaborators/adm/permission": { body: { permission: "admin" } },
    "/collaborators/mnt/permission": { body: { permission: "maintain" } },
    "/collaborators/wrt/permission": { body: { permission: "write" } },
  });
  const config = { source: "collaborator-permission", collaboratorPermissions: ["admin", "maintain"] };
  const trusted = await resolveTrustedApprovers([rv("adm"), rv("mnt"), rv("wrt"), rv("nobody")], config, ctx, { fetchImpl: impl });
  assert.deepEqual(trusted.sort(), ["adm", "mnt"]);
});

test("team source trusts only active members of the configured team", async () => {
  const { impl, calls } = mockFetch({
    "/teams/maintainers/memberships/member": { body: { state: "active" } },
    "/teams/maintainers/memberships/pending": { body: { state: "pending" } },
  });
  const config = { source: "team", team: "Jayesh-Gaming-World/maintainers" };
  const trusted = await resolveTrustedApprovers([rv("member"), rv("pending"), rv("outsider")], config, ctx, { fetchImpl: impl });
  assert.deepEqual(trusted, ["member"]);
  assert.ok(calls.every((u) => u.includes("/orgs/Jayesh-Gaming-World/teams/maintainers/memberships/")));
});

test("logins source trusts only the configured logins, case-insensitively", async () => {
  const config = { source: "logins", logins: ["Listed-One"] };
  const trusted = await resolveTrustedApprovers([rv("listed-one"), rv("other")], config, ctx, {});
  assert.deepEqual(trusted, ["listed-one"]);
});

test("a permission lookup error other than 404 fails instead of guessing", async () => {
  const { impl } = mockFetch({ "/permission": { status: 500, body: { message: "boom" } } });
  await assert.rejects(
    resolveTrustedApprovers([rv("adm")], { source: "collaborator-permission" }, ctx, { fetchImpl: impl }),
    /HTTP 500/,
  );
});

test("bot reviews are never looked up or trusted", async () => {
  const list = approvingReviewers([
    rv("game-arena-grok-bot[bot]"),
    { ...rv("maintainer-one"), user: { login: "maintainer-one", type: "Bot" } },
    { ...rv("human-maintainer"), user: { login: "human-maintainer", type: "User" } },
  ]);
  assert.deepEqual(list, ["human-maintainer"]);
  const { impl } = mockFetch({ "/permission": { body: { permission: "admin" } } });
  const trusted = await resolveTrustedApprovers([rv("game-arena-grok-bot[bot]")], { source: "collaborator-permission" }, ctx, { fetchImpl: impl });
  assert.deepEqual(trusted, []);
});

test("protected author permission is independently resolved even without a review", async () => {
  const { impl } = mockFetch({
    "/collaborators/maintainer/permission": { body: { permission: "maintain" } },
    "/collaborators/contributor/permission": { body: { permission: "write" } },
  });
  const config = { source: "collaborator-permission" };
  assert.deepEqual(await resolveTrustedApprovers([], config, ctx, { fetchImpl: impl }, "maintainer"), ["maintainer"]);
  assert.deepEqual(await resolveTrustedApprovers([], config, ctx, { fetchImpl: impl }, "contributor"), []);
});
