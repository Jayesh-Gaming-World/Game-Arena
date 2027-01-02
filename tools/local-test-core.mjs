import { readdirSync } from "node:fs";

// Select individual API cases so quick doesn't pick up long-running outage or load tests.
const quickBackend = [
  "test_api.py::test_health",
  "test_readiness.py::test_recovers_after_outage",
  "test_api.py::test_version",
  "test_api.py::test_create_score_and_leaderboard",
  "test_api.py::test_rejects_made_over_taken",
  "test_api.py::test_api_browser_policy",
  "test_api.py::test_browser_cookie_login_and_guest_feedback",
  "test_api.py::test_feedback_guest_isolation",
  "test_api.py::test_signed_in_wallet_is_separate_from_guest",
  "test_game_control.py::test_default_catalog_and_developer_permissions",
  "test_club.py::test_mutual_acceptance_and_late_join",
  "test_cache_headers.py::test_html_entry_is_never_cached",
  "test_cache_headers.py::test_hashed_expo_assets_are_cached_for_good",
].map(name => "backend/tests/" + name);

// Watchdog and game performance already belong to the full Node inventory.
const quickNode = [
  "startup", "rollback",
  "game-loading", "game-performance", "loading-gate", "medium-quality", "bowling",
  "game-availability", "club-live", "hyperPuckOnline", "cookie-banner", "signOut",
].map(name => "tools/" + name + ".test.mjs");

const task = (id, label, args, timeout, env = {}) => ({ id, label, args, timeout, env });

export function corePlan(mode) {
  if (mode !== "quick" && mode !== "full") throw new Error("Expected quick or full");
  const full = mode === "full";
  const files = readdirSync(new URL(".", import.meta.url))
    .filter(name => name.endsWith(".test.mjs")).sort().map(name => "tools/" + name);
  const selected = full ? files : [...quickNode, ...files.filter(file => file.startsWith("tools/local-test"))];
  const report = "/results/backend.xml";
  const tasks = [
    task("guard", "Database safety checks", ["python3", "tools/check_db_guard.py"], 60),
    task("backend", full ? "Backend tests" : "API smoke tests",
      ["bash", "tools/test-backend.sh", ...(full ? [] : quickBackend)], full ? 1800 : 120,
      { PYTEST_JUNITXML: report, PIP_NO_INDEX: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1" }),
    task("node", full ? "Node unit tests" : "Node smoke tests", [
      "node", "--test", "--test-concurrency=3",
      "--test-reporter=spec", "--test-reporter-destination=stdout",
      "--test-reporter=junit", "--test-reporter-destination=/results/node.xml",
      ...selected,
    ], full ? 900 : 120),
    task("web-chunks", "Web startup chunks", ["node", "tools/check-web-chunks.mjs"], 60),
    task("packed-models", "Packed model decoding",
      ["node", "--experimental-strip-types", "tools/check-packed-models.mjs"], 120),
    task("ios", "iOS package checks", ["node", "tools/test-ios-package.mjs"], 60),
  ];
  if (full) tasks.push(
    task("typescript", "TypeScript", ["node", "client/node_modules/typescript/bin/tsc", "--noEmit", "-p", "client"], 600),
    task("catalog", "Test catalog", ["node", "tools/check-test-catalog.mjs"], 120),
    task("collab", "Offline contributor workflow", ["python3", "tools/test_send_collab_pr.py"], 180),
    task("cache-headers", "Cache header coverage", ["python3", "tools/verify-cache-header-results.py", report], 60),
  );
  return tasks;
}
