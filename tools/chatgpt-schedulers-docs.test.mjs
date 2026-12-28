import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const guide = read("docs/chatgpt-schedulers.md");

test("ChatGPT scheduler onboarding is discoverable from contributor entry points", () => {
  assert.match(read("AGENTS.md"), /\]\(docs\/ci\.md\)/);
  assert.match(read("CONTRIBUTING.md"), /\]\(docs\/chatgpt-schedulers\.md\)/);
  assert.match(read("docs/ci.md"), /\]\(chatgpt-schedulers\.md\)/);
});

test("ChatGPT scheduler guidance distinguishes opt-in failover from enforced fencing", () => {
  for (const term of ["Run on my machine", "every minute", "Hourly reconciliation",
    "expected_sha", "force=false", "pending write", "server-enforced fencing token",
    "stop writes", "single-writer", "not a five-minute failover SLA", "maintainer approval"]) {
    assert.ok(guide.includes(term), "missing scheduler safety guidance: " + term);
  }
  assert.match(guide.replace(/\s+/g, " "), /fresh heartbeat does not revoke a valid cloud lease/);
  assert.match(guide, /does not grant permissions or install a scheduler/);
});
