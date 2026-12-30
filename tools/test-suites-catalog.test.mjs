import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildCatalog,
  extractBrowserTests,
  extractNodeTests,
  extractPytestTests,
  githubBlobUrl,
  humanizeTestName,
  SUITE_TYPES,
} from "./generate-test-catalog.mjs";
import { buildPayload, enrichTestCase, parseJunitXml, resolveGithubJobId } from "./report-ci-test-suite.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

test("extractPytestTests reads docstrings, class methods, line numbers, and humanized fallbacks", () => {
  const sample = [
    "class TestAuth:",
    "    def test_valid_token(self):",
    '        """Accepts a valid developer bearer token."""',
    "        assert True",
    "",
    "def test_rejects_expired_session():",
    "    assert True",
  ].join("\n");

  const tests = extractPytestTests(sample, "backend/tests/test_sample.py");
  assert.equal(tests.length, 2);
  assert.equal(tests[0].test_name, "TestAuth::test_valid_token");
  assert.equal(tests[0].description, "Accepts a valid developer bearer token.");
  assert.equal(tests[0].line_number, 2);
  assert.ok(tests[0].github_url.endsWith("/backend/tests/test_sample.py#L2"));

  assert.equal(tests[1].test_name, "test_rejects_expired_session");
  assert.match(tests[1].description, /rejects expired session/i);
  assert.equal(tests[1].line_number, 6);
});

test("extractNodeTests captures nested describe titles and exact line numbers", () => {
  const sample = [
    'describe("Test Suites", () => {',
    '  test("filters by suite type", () => {',
    "    assert.ok(true);",
    "  });",
    "});",
  ].join("\n");

  const tests = extractNodeTests(sample, "tools/sample.test.mjs");
  assert.equal(tests.length, 1);
  assert.equal(tests[0].test_name, "Test Suites › filters by suite type");
  assert.equal(tests[0].line_number, 2);
  assert.ok(tests[0].github_url.endsWith("/tools/sample.test.mjs#L2"));
});

test("extractBrowserTests extracts named checks and falls back to top file comment", () => {
  const withChecks = [
    "// Verifies desktop layout fits without scroll.",
    "async function checkDesktopLayout() {}",
  ].join("\n");
  const parsed = extractBrowserTests(withChecks, "tools/sample.browser.mjs");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].test_name, "checkDesktopLayout");
  assert.equal(parsed[0].description, "Verifies desktop layout fits without scroll.");

  const fallback = [
    "// Exercises Fast Hoops touch and keyboard controls.",
    "async function run() {}",
  ].join("\n");
  const parsedFallback = extractBrowserTests(fallback, "tools/fast-hoops.browser.mjs");
  assert.equal(parsedFallback.length, 1);
  assert.equal(parsedFallback[0].description, "Exercises Fast Hoops touch and keyboard controls.");
});

test("parseJunitXml handles passed, failed, and skipped testcases", () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<testsuite name="pytest" tests="3" failures="1" skipped="1">
  <testcase classname="tests.test_a" name="test_ok" time="0.250" file="backend/tests/test_a.py" line="12"/>
  <testcase classname="tests.test_a" name="test_bad" time="1.500">
    <failure message="AssertionError: expected 200">traceback line</failure>
  </testcase>
  <testcase classname="tests.test_a" name="test_skip" time="0.001"><skipped message="not applicable"/></testcase>
</testsuite>`;

  const cases = parseJunitXml(xml);
  assert.equal(cases.length, 3);
  assert.equal(cases[0].status, "passed");
  assert.equal(cases[0].duration_ms, 250);
  assert.equal(cases[1].status, "failed");
  assert.equal(cases[1].duration_ms, 1500);
  assert.equal(cases[1].error_summary, "AssertionError: expected 200");
  assert.equal(cases[2].status, "skipped");
});

test("enrichTestCase matches parametrized pytest names against static catalog", () => {
  const index = {
    byId: new Map(),
    byName: new Map([
      ["test_rate_limit", {
        test_id: "backend/tests/test_sec.py::test_rate_limit",
        test_name: "test_rate_limit",
        description: "Blocks bursts above 30 requests per minute.",
        file_path: "backend/tests/test_sec.py",
        line_number: 44,
      }],
    ]),
    byTail: new Map(),
  };

  const enriched = enrichTestCase(
    { name: "test_rate_limit[case-1]", classname: "test_sec", file: "", line: null, status: "passed", duration_ms: 85, error_summary: null },
    index,
  );
  assert.equal(enriched.description, "Blocks bursts above 30 requests per minute.");
  assert.equal(enriched.file_path, "backend/tests/test_sec.py");
  assert.equal(enriched.line_number, 44);
});

test("buildPayload normalizes GitHub environment metadata cleanly", () => {
  const payload = buildPayload(
    { suite: "security", type: "backend", status: "success", durationMs: "42000" },
    {
      GITHUB_REPOSITORY: "Jayesh-Gaming-World/Game-Arena",
      GITHUB_RUN_ID: "123456",
      GITHUB_JOB_ID: "789",
      GITHUB_REF: "refs/pull/251/merge",
      GITHUB_HEAD_REF: "feat/251-test-suites-dashboard",
      GITHUB_SHA: "deadbeef",
      GITHUB_WORKFLOW: "Lobby startup",
    },
  );
  assert.equal(payload.status, "passed");
  assert.equal(payload.github_run_id, 123456);
  assert.equal(payload.pr_number, 251);
  assert.equal(payload.branch, "feat/251-test-suites-dashboard");
  assert.equal(payload.duration_ms, 42000);
});

test("generated static test catalog covers all 6 suite types and matches repo structure", () => {
  // Feedback #379: pull requests never commit backend/app/test_suites_catalog.json;
  // the post-merge job on main regenerates it. So this checks the generator's
  // fresh output, not the committed file, and never fails a pull request (or a
  // merge commit on main) just because the committed catalog is behind.
  const fresh = buildCatalog(REPO_ROOT);
  assert.ok(fresh.total_suites > 0);
  assert.equal(fresh.total_suites, fresh.suites.length);
  assert.equal(fresh.total_tests, fresh.suites.reduce((sum, suite) => sum + suite.tests.length, 0));
  for (const suite of fresh.suites) {
    assert.equal(suite.test_count, suite.tests.length, "test_count mismatch in " + suite.suite_name);
    const ids = suite.tests.map((entry) => entry.test_id);
    assert.equal(new Set(ids).size, ids.length, "Duplicate test IDs in " + suite.suite_name);
  }
  const typesPresent = new Set(fresh.suites.map((s) => s.suite_type));
  for (const t of SUITE_TYPES) {
    assert.ok(typesPresent.has(t.id), "Missing suite type in catalog: " + t.id);
  }
  // The committed catalog stays readable for the backend even while it lags main.
  const committed = JSON.parse(readFileSync(new URL("../backend/app/test_suites_catalog.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(committed.suites), "committed catalog has suites");
  assert.ok(githubBlobUrl("backend/app/main.py", 12).endsWith("/backend/app/main.py#L12"));
  assert.match(humanizeTestName("test_handles_empty_list", "test_foo.py"), /handles empty list/i);
});

test("resolveGithubJobId finds the numeric Actions job id that GitHub does not expose as GITHUB_JOB_ID", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    return {
      ok: true,
      json: async () => ({
        jobs: [
          { id: 111, name: "enforce-rules" },
          { id: 222, name: "security" },
          { id: 333, name: "watchdog" },
        ],
      }),
    };
  };
  const env = {
    GITHUB_RUN_ID: "555",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REPOSITORY: "Jayesh-Gaming-World/Game-Arena",
    GITHUB_JOB: "security",
    GITHUB_TOKEN: "token-value",
  };
  assert.equal(await resolveGithubJobId({ suite: "Node unit tests" }, env, fakeFetch), 222);
  assert.match(calls[0].url, /\/repos\/Jayesh-Gaming-World\/Game-Arena\/actions\/runs\/555\/attempts\/1\/jobs/);
  assert.equal(buildPayload({ suite: "security", resolvedJobId: 222 }, env).github_job_id, 222);

  // Without a token, or when the API fails, the reporter falls back to 0 and never throws.
  assert.equal(await resolveGithubJobId({ suite: "security" }, { ...env, GITHUB_TOKEN: "" }, fakeFetch), 0);
  assert.equal(await resolveGithubJobId({ suite: "security" }, env, async () => ({ ok: false })), 0);
  assert.equal(await resolveGithubJobId({ suite: "security" }, env, async () => { throw new Error("offline"); }), 0);
  assert.equal(buildPayload({ suite: "security" }, env).github_job_id, 0);
  assert.equal(await resolveGithubJobId({}, { ...env, GITHUB_JOB_ID: "444" }, fakeFetch), 444);
});

test("Test Suites UI browser check is wired into the Lobby startup workflow", async () => {
  const workflow = readFileSync(new URL("../.github/workflows/browser-tests.yml", import.meta.url), "utf8");
  assert.match(workflow, /node tools\/ci-browser-suites\.mjs --check "\$BROWSER_CHECK"/);
  const suites = readFileSync(new URL("./ci-browser-suites.mjs", import.meta.url), "utf8");
  assert.match(suites, /suite\("Test Suites UI"[^\n]*command\("test-suites"\)/);
  // Feedback #379: the committed catalog is regenerated after merge, so read fresh generator output.
  const catalog = buildCatalog(REPO_ROOT);
  const suite = catalog.suites.find((s) => s.suite_name === "Test Suites UI");
  assert.ok(suite, "catalog lists the Test Suites UI suite");
  assert.equal(suite.suite_type, "ui");
  // Regression: all three Test Suites requests must use the real cookie-aware session helper.
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const { stripTypeScriptTypes } = await import('node:module');
  const source = read("client/src/dev/testSuitesApi.ts");
  const auth = read("client/src/auth.ts").match(/export function authHeaders\(token: string\): Record<string, string> \{[\s\S]*?\n\}/)?.[0];
  assert.ok(auth, "shared session header helper missing");
  assert.match(source, /import \{ authHeaders \} from "\.\.\/auth"/);
  assert.match(source, /import \{ apiRequest, isApiError \} from "\.\.\/api"/);
  // Use the actual auth helper with an instrumented transport, without loading native Expo modules.
  const calls = [];
  const mock = "const calls = []; export { calls }; async function apiRequest(base,path,init) { calls.push({base,path,init}); return {}; } function isApiError() { return false; }";
  const code = stripTypeScriptTypes(auth + "\n" + source.replace(/^import[\s\S]*?from "[^"]+";\n/gm, ""), { mode: "transform" });
  const mod = await import("data:text/javascript;base64," + Buffer.from(mock + "\n" + code).toString("base64"));
  for (const token of ["cookie-session", "native-token", ""]) {
    await mod.listTestSuites("https://fixture.invalid", token, { type: "backend", windowDays: 14 });
    await mod.getTestSuiteDetail("https://fixture.invalid", token, "security", 14);
    await mod.syncGithubTestRuns("https://fixture.invalid", token);
  }
  for (const [i, call] of mod.calls.entries()) {
    assert.deepEqual(call.init.headers, i >= 3 && i < 6 ? { Authorization: "Bearer native-token" } : {});
    assert.equal(call.init.method, i % 3 === 2 ? "POST" : undefined);
  }
  assert.equal(mod.calls.length, 9);
  assert.match(read("client/src/api.ts"), /credentials: "include"/);
});

test("Test Suites UI asserts header controls do not overlap on desktop, portrait, and landscape", () => {
  const browser = readFileSync(new URL("./test-suites.browser.mjs", import.meta.url), "utf8");
  assert.match(browser, /async function assertHeaderNoOverlap/);
  assert.match(browser, /assertHeaderNoOverlap\(page, label \+ " overview"\)/);
  assert.match(browser, /assertHeaderNoOverlap\(page, label \+ " detail"\)/);
  assert.match(browser, /width: 1280, height: 800/);
  assert.match(browser, /width: 390, height: 844/);
  assert.match(browser, /width: 844, height: 390/);
  const css = readFileSync(new URL("../client/src/dev/testSuites.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-height: 500px\) and \(min-width: 721px\)/);
  assert.match(css, /\.devts \.devfb-heading \.devfb-btn \{[\s\S]*?width: auto;/);
});

test("Agent Skillset UI browser check belongs to Browser tests", () => {
  const catalog = JSON.parse(readFileSync(new URL("../backend/app/test_suites_catalog.json", import.meta.url), "utf8"));
  const suite = catalog.suites.find((s) => s.suite_name === "Agent Skillset UI");
  assert.ok(suite, "catalog lists the Agent Skillset UI suite");
  assert.equal(suite.workflow_name, "Browser tests");
  const workflow = readFileSync(new URL("../.github/workflows/browser-tests.yml", import.meta.url), "utf8");
  assert.match(workflow, /^name: Browser tests$/m);
  assert.ok(workflow.includes('node tools/ci-browser-suites.mjs --check "$BROWSER_CHECK"'));
  const suites = readFileSync(new URL("./ci-browser-suites.mjs", import.meta.url), "utf8");
  assert.ok(suites.split("\n").some((line) => line.includes('suite("Agent Skillset UI"') && line.includes('command("agent-skillset")')));
});
