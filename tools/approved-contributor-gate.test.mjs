import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import {
  APPROVED_CONTRIBUTORS_URL,
  decideGate,
  fetchApprovedContributors,
  normalizeActorSlug,
  parseLifecycleOwner,
  runGate,
  unapprovedComment,
  maintainersFromPayload,
} from "./approved_contributor_gate.mjs";
import { evaluatePrRules } from "./check_pr_rules.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const approved = new Set(["jayeshvenkat", "vsundramurthy", "y3shw8nth"]);
const reachable = { reachable: true, logins: approved, attempts: 1 };

// ---------- Lifecycle-Owner parsing ----------

test("parses Lifecycle-Owner: <login> (<actor>)", () => {
  const r = parseLifecycleOwner("Feedback: #184\nLifecycle-Owner: jayeshVenkat (grok-bot)");
  assert.equal(r.valid, true);
  assert.equal(r.login, "jayeshVenkat");
  assert.equal(r.actor, "grok-bot");
});

test("accepts Lifecycle owner: header case-insensitively and markdown emphasis", () => {
  for (const line of [
    "Lifecycle owner: vsundramurthy (chatgpt)",
    "lifecycle-owner: vsundramurthy (chatgpt)",
    "LIFECYCLE OWNER: vsundramurthy (chatgpt)",
    "- **Lifecycle-Owner:** vsundramurthy (chatgpt)",
    "> Lifecycle-Owner: @vsundramurthy (ChatGPT)",
  ]) {
    const r = parseLifecycleOwner(line);
    assert.equal(r.valid, true, line);
    assert.equal(r.login, "vsundramurthy", line);
    assert.equal(r.actor, "chatgpt", line);
  }
});

test("normalizes actor names to kebab-case slugs", () => {
  assert.equal(normalizeActorSlug("Grok Bot"), "grok-bot");
  assert.equal(normalizeActorSlug("Claude Code"), "claude-code");
  assert.equal(normalizeActorSlug("  Gemini "), "gemini");
  assert.equal(normalizeActorSlug("Human"), "human");
  assert.equal(normalizeActorSlug("chat_gpt"), "chat-gpt");
  assert.equal(parseLifecycleOwner("Lifecycle-Owner: y3shw8nth (Grok Bot)").actor, "grok-bot");
});

test("missing or malformed lifecycle owner lines are invalid", () => {
  assert.equal(parseLifecycleOwner("Feedback: #1").present, false);
  assert.equal(parseLifecycleOwner("Feedback: #1").valid, false);
  for (const line of [
    "Lifecycle owner: vsundramurthy/chatgpt-qe",
    "Lifecycle-Owner: jayeshVenkat",
    "Lifecycle-Owner: <github_login> (<actor>)",
    "Lifecycle-Owner: jayeshVenkat ()",
    "Lifecycle-Owner: (grok-bot)",
    "Lifecycle-Owner: bad login! (human)",
    "Lifecycle-Owner: jayeshVenkat (<>)",
  ]) {
    const r = parseLifecycleOwner(line);
    assert.equal(r.present, true, line);
    assert.equal(r.valid, false, line);
  }
  assert.equal(parseLifecycleOwner(null).valid, false);
});

// ---------- enforce-rules requires the line ----------

const pr = (body) => ({ author: "jayeshVenkat", title: "Gate (#184)", body, files: ["docs/ci-commands.md"] });

test("enforce-rules passes with Feedback and Lifecycle-Owner lines", () => {
  const r = evaluatePrRules(pr("Feedback: #184\nLifecycle-Owner: jayeshVenkat (grok-bot)"));
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.equal(r.lifecycleOwner.actor, "grok-bot");
});

test("enforce-rules fails without a lifecycle owner line with the expected format", () => {
  const r = evaluatePrRules(pr("Feedback: #184"));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /No lifecycle owner line found/);
  assert.match(r.errors.join(" "), /Lifecycle-Owner: <github_login> \(<actor>\)/);
});

test("enforce-rules fails on the legacy owner-id format", () => {
  const r = evaluatePrRules(pr("Feedback: #184\nLifecycle owner: jayeshVenkat/grok"));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /Invalid lifecycle owner line/);
});

// ---------- approved contributor gate decisions ----------

test("approved author passes (case-insensitive)", () => {
  const d = decideGate({
    pr: { action: "opened", state: "open", author: "JayeshVenkat", body: "Lifecycle-Owner: jayeshVenkat (grok-bot)", labels: [] },
    lookup: reachable,
  });
  assert.equal(d.outcome, "approved");
  assert.equal(d.pass, true);
  assert.equal(d.close, false);
  assert.deepEqual(d.addLabels, ["actor:grok-bot"]);
});

test("approved author without a valid actor gets no label but still passes the gate", () => {
  const d = decideGate({ pr: { action: "opened", state: "open", author: "y3shw8nth", body: "Feedback: #1", labels: [] }, lookup: reachable });
  assert.equal(d.pass, true);
  assert.deepEqual(d.addLabels, []);
});

test("actor label sync removes stale actor labels and keeps the current one", () => {
  const d = decideGate({
    pr: { action: "edited", state: "open", author: "vsundramurthy", body: "Lifecycle owner: vsundramurthy (Claude)", labels: ["actor:chatgpt", "bug", "actor:claude"] },
    lookup: reachable,
  });
  assert.deepEqual(d.addLabels, []);
  assert.deepEqual(d.removeLabels, ["actor:chatgpt"]);
  const d2 = decideGate({
    pr: { action: "edited", state: "open", author: "vsundramurthy", body: "Lifecycle-Owner: vsundramurthy (gemini)", labels: ["actor:chatgpt"] },
    lookup: reachable,
  });
  assert.deepEqual(d2.addLabels, ["actor:gemini"]);
  assert.deepEqual(d2.removeLabels, ["actor:chatgpt"]);
});

test("unapproved or revoked author is closed on opened and reopened and fails", () => {
  for (const action of ["opened", "reopened"]) {
    const d = decideGate({ pr: { action, state: "open", author: "stranger", body: "", labels: [] }, lookup: reachable });
    assert.equal(d.outcome, "unapproved");
    assert.equal(d.pass, false);
    assert.equal(d.close, true, action);
    assert.equal(d.comment, true, action);
  }
  const revoked = decideGate({
    pr: { action: "opened", state: "open", author: "former-contributor", body: "", labels: [] },
    lookup: { reachable: true, logins: new Set(["jayeshvenkat"]), attempts: 1 },
  });
  assert.equal(revoked.close, true);
});

test("unapproved author on edited or synchronize fails without closing", () => {
  for (const action of ["edited", "synchronize"]) {
    const d = decideGate({ pr: { action, state: "open", author: "stranger", body: "", labels: [] }, lookup: reachable });
    assert.equal(d.pass, false);
    assert.equal(d.close, false, action);
  }
  const closed = decideGate({ pr: { action: "reopened", state: "closed", author: "stranger", body: "", labels: [] }, lookup: reachable });
  assert.equal(closed.close, false);
});

test("unreachable allowlist fails without closing", () => {
  const d = decideGate({
    pr: { action: "opened", state: "open", author: "jayeshVenkat", body: "", labels: [] },
    lookup: { reachable: false, error: "HTTP 503", attempts: 3 },
  });
  assert.equal(d.outcome, "unreachable");
  assert.equal(d.pass, false);
  assert.equal(d.close, false);
  assert.equal(d.comment, false);
  assert.match(d.message, /left open/);
  assert.match(d.message, /auto-merge blocked until re-run/);
});

// ---------- fetching with retries ----------

function fakeFetch(responses) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { impl, calls };
}
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const bad = (status) => ({ ok: false, status, json: async () => ({}) });

test("fetch retries transient failures with 3s and 6s backoff", async () => {
  const { impl, calls } = fakeFetch([new Error("network down"), bad(503), ok({ contributors: [{ github_login: "JayeshVenkat" }] })]);
  const waits = [];
  const r = await fetchApprovedContributors({ fetchImpl: impl, sleep: async (ms) => waits.push(ms) });
  assert.equal(r.reachable, true);
  assert.equal(r.attempts, 3);
  assert.ok(r.logins.has("jayeshvenkat"));
  assert.deepEqual(waits, [3000, 6000]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0], APPROVED_CONTRIBUTORS_URL);
});

test("fetch gives up after 3 attempts and reports unreachable", async () => {
  const { impl, calls } = fakeFetch([bad(500), bad(502), new Error("timeout"), ok({ contributors: [] })]);
  const r = await fetchApprovedContributors({ fetchImpl: impl, sleep: async () => {} });
  assert.equal(r.reachable, false);
  assert.equal(calls.length, 3);
});

test("unexpected payload shape counts as unreachable, revoked rows are ignored", async () => {
  const { impl } = fakeFetch([ok({ nope: true }), ok([]), ok("x")]);
  const r = await fetchApprovedContributors({ fetchImpl: impl, sleep: async () => {} });
  assert.equal(r.reachable, false);
  const { impl: impl2 } = fakeFetch([ok({ contributors: [{ github_login: "a", status: "revoked" }, { github_login: "B", status: "active" }] })]);
  const r2 = await fetchApprovedContributors({ fetchImpl: impl2, sleep: async () => {} });
  assert.deepEqual([...r2.logins], ["b"]);
});

// ---------- runGate side effects with a fake GitHub client ----------

function fakeGithub({ pr, labels = [] }) {
  const calls = { comments: [], closed: [], added: [], removed: [], createdLabels: [] };
  const github = {
    paginate: async () => [],
    rest: {
      pulls: {
        get: async () => ({ data: { ...pr, labels: labels.map((name) => ({ name })) } }),
        update: async (args) => { calls.closed.push(args); return { data: {} }; },
      },
      issues: {
        listComments: async () => ({ data: [] }),
        createComment: async (args) => { calls.comments.push(args); return { data: {} }; },
        getLabel: async ({ name }) => { if (name === "actor:existing") return { data: {} }; const e = new Error("Not Found"); e.status = 404; throw e; },
        createLabel: async (args) => { calls.createdLabels.push(args.name); return { data: {} }; },
        addLabels: async (args) => { calls.added.push(...args.labels); return { data: {} }; },
        removeLabel: async (args) => { calls.removed.push(args.name); return { data: {} }; },
      },
    },
  };
  return { github, calls };
}
function fakeCore() {
  const out = { failed: [] };
  return {
    out,
    core: {
      info: () => {},
      warning: () => {},
      setFailed: (m) => out.failed.push(m),
      summary: { addHeading() { return this; }, addRaw() { return this; }, async write() { return this; } },
    },
  };
}
const contextFor = (action, pr) => ({ payload: { action, pull_request: pr }, repo: { owner: "Jayesh-Gaming-World", repo: "Game-Arena" } });

test("runGate closes and comments on an unapproved opened PR", async () => {
  const prData = { number: 7, state: "open", body: "", user: { login: "stranger" } };
  const { github, calls } = fakeGithub({ pr: prData });
  const { core, out } = fakeCore();
  const d = await runGate({ github, context: contextFor("opened", prData), core, fetchImpl: async () => ok({ contributors: [{ github_login: "jayeshVenkat" }] }) });
  assert.equal(d.outcome, "unapproved");
  assert.equal(calls.comments.length, 1);
  assert.match(calls.comments[0].body, /Only approved Private Contributors/);
  assert.equal(calls.closed.length, 1);
  assert.equal(calls.closed[0].state, "closed");
  assert.equal(out.failed.length, 1);
  assert.match(unapprovedComment("stranger"), /@stranger/);
});

test("runGate leaves the PR open and fails when the allowlist is unreachable", async () => {
  const prData = { number: 8, state: "open", body: "", user: { login: "jayeshVenkat" } };
  const { github, calls } = fakeGithub({ pr: prData });
  const { core, out } = fakeCore();
  const d = await runGate({ github, context: contextFor("opened", prData), core, fetchImpl: async () => bad(503), sleep: async () => {} });
  assert.equal(d.outcome, "unreachable");
  assert.equal(calls.closed.length, 0);
  assert.equal(calls.comments.length, 0);
  assert.equal(out.failed.length, 1);
  assert.match(out.failed[0], /auto-merge blocked until re-run/);
});

test("runGate labels an approved PR and removes stale actor labels", async () => {
  const prData = { number: 9, state: "open", body: "Lifecycle-Owner: vsundramurthy (Grok Bot)", user: { login: "vsundramurthy" } };
  const { github, calls } = fakeGithub({ pr: prData, labels: ["actor:chatgpt"] });
  const { core, out } = fakeCore();
  const d = await runGate({ github, context: contextFor("edited", prData), core, fetchImpl: async () => ok({ contributors: [{ github_login: "vsundramurthy" }] }) });
  assert.equal(d.pass, true);
  assert.deepEqual(calls.createdLabels, ["actor:grok-bot"]);
  assert.deepEqual(calls.added, ["actor:grok-bot"]);
  assert.deepEqual(calls.removed, ["actor:chatgpt"]);
  assert.equal(calls.closed.length, 0);
  assert.equal(out.failed.length, 0);
});

// ---------- repository contract ----------

test("PR template asks for Feedback and Lifecycle-Owner lines", () => {
  const tpl = read(".github/PULL_REQUEST_TEMPLATE.md");
  assert.ok(tpl.includes('Feedback: `#<id>`'));
  assert.match(tpl, /Lifecycle-Owner: <github_login> \(<actor>\)/);
  for (const actor of ["human", "grok-bot", "chatgpt", "claude", "gemini"]) assert.ok(tpl.includes(actor), actor);
  assert.equal(existsSync(new URL(".github/approved-contributors.json", root)), false);
});

test("no pull_request_target contributor gate workflow remains", () => {
  assert.equal(existsSync(new URL(".github/workflows/approved-contributor-gate.yml", root)), false);
  const dir = new URL(".github/workflows/", root);
  const workflows = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
  // Feedback #237: enforce-rules runs inside the unified Lobby startup workflow.
  assert.ok(workflows.includes("lobby-smoke.yml"), "Lobby startup workflow is present");
  assert.ok(!workflows.includes("enforce-rules.yml"), "enforce-rules runs once, inside the Lobby startup workflow");
  assert.match(readFileSync(new URL("lobby-smoke.yml", dir), "utf8"), /\n  enforce-rules:\n[\s\S]*?node tools\/check_pr_rules\.mjs/);
  for (const name of workflows) {
    const wf = readFileSync(new URL(name, dir), "utf8");
    assert.doesNotMatch(wf, /^\s*pull_request_target\s*:/m, `${name} must not use pull_request_target`);
  }
});

test("enforce-rules still imports the Lifecycle-Owner helpers", () => {
  const rules = read("tools/check_pr_rules.mjs");
  assert.match(rules, /from "\.\/approved_contributor_gate\.mjs"/);
  assert.match(rules, /parseLifecycleOwner/);
  assert.equal(existsSync(new URL("tools/approved_contributor_gate.mjs", root)), true);
});

test("docs say the webhook review/gate routine gates contributors and syncs actor labels", () => {
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md", "docs/PROJECT_SETUP_PLAYBOOK.md"]) {
    const text = read(doc);
    assert.doesNotMatch(text, /approved-contributor-gate\.yml/, doc);
    assert.doesNotMatch(text, /\]\([^)]*approved-contributor-gate/, doc);
    assert.match(text, /webhook review\/gate routine/, doc);
    assert.match(text, /\/api\/contributors\/approved/, doc);
    assert.match(text, /actor:<slug>/, doc);
    assert.match(text, /`enforce-rules` (still validates|fails)/, doc);
    assert.ok(text.includes('Feedback: `#<id>`') || (doc === "AGENTS.md" && text.includes("Feedback: #<id>")), doc);
    assert.match(text, /Lifecycle-Owner: <github_login> \(<actor>\)/, doc);
  }
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md"]) {
    const text = read(doc);
    assert.match(text, /No `pull_request_target` GitHub Action is needed/, doc);
    assert.ok(text.includes('`enforce-rules` still validates `` Feedback: `#<id>` `` and') || (doc === "AGENTS.md" && /`enforce-rules` still validates `Feedback: #<id>` and/.test(text)), doc);
    assert.doesNotMatch(text, /the gate then swaps/, doc);
  }
  const playbook = read("docs/PROJECT_SETUP_PLAYBOOK.md");
  assert.match(playbook, /does not use a\s+`pull_request_target` workflow/);
  assert.doesNotMatch(playbook, /approved contributor gate/);
});

test("docs describe the Private Contributors contract and handoff lifecycle", () => {
  for (const doc of ["AGENTS.md", "CONTRIBUTING.md"]) {
    const text = read(doc);
    assert.match(text, /Private Contributors/, doc);
    assert.match(text, /\/api\/contributors\/approved/, doc);
    assert.match(text, /Lifecycle-Owner: <github_login> \(<actor>\)/, doc);
    assert.match(text, /actor:<slug>|actor:<actor>/, doc);
    assert.match(text, /is:pr is:open author:<login> label:actor:<actor>/, doc);
    assert.match(text, /is:pr is:merged author:<login> label:actor:<actor>/, doc);
    assert.match(text, /Verify before mutating/, doc);
    assert.match(text, /Lifecycle-Owner: <login> \(human\)/, doc);
    assert.match(text, /actor:chatgpt-qe/, doc);
  }
});

test("maintainersFromPayload extracts active owner logins and their configured maintainer_actor", () => {
  const m = maintainersFromPayload({
    contributors: [
      { github_login: "AliceOwner", role: "owner", status: "active", maintainer_actor: "grok-bot" },
      { github_login: "BobMaintainer", role: "owner", status: "active", maintainer_actor: null },
      { github_login: "RevokedOwner", role: "owner", status: "revoked", maintainer_actor: "claude" },
      { github_login: "CarolContrib", role: "contributor", status: "active", maintainer_actor: null },
    ],
  });
  assert.equal(m.size, 2);
  assert.deepEqual(m.get("aliceowner"), { login: "AliceOwner", actor: "grok-bot" });
  assert.deepEqual(m.get("bobmaintainer"), { login: "BobMaintainer", actor: null });
  assert.equal(m.has("revokedowner"), false);
  assert.equal(m.has("carolcontrib"), false);
});
