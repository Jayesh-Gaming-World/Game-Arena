// Audit-only, feedback #320. Never used as a runtime CI selector.
// Compare explicit ownership with the current selector; safe suggestions are
// always a union, not a replacement. Ambiguous/unknown coverage is full.
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { BROWSER_SUITES, LOBBY_MATRIX, NESTED_BROWSER_SCRIPTS } from "./ci-browser-suites.mjs";
import { affectedChecks, affectedGateScope, BROWSER_CHECKS } from "./ci-affected-checks.mjs";

const root = new URL("../", import.meta.url);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const sorted = values => [...new Set(values)].sort();
const union = (left, right) => left === "all" || right === "all" ? "all" : sorted([...left, ...right]);
const workflowOwners = {
  ".github/workflows/browser-tests.yml": "browser",
  ".github/workflows/multiplayer-browser.yml": "two-players",
};
const directCommandOwners = {
  "tools/startup.browser.mjs": ["browser"],
  "tools/multiplayer.browser.mjs": ["two-players"],
  "tools/club-join-notice.browser.mjs": ["two-players"],
  "tools/club-duel-final.browser.mjs": ["two-players"],
  "tools/turbo-live.browser.mjs": ["two-players"],
};

function invariant(condition, detail) {
  if (!condition) throw new Error("Feature ownership: " + detail);
}

function pathIsValid(value, directory = false) {
  if (typeof value !== "string" || !value || value !== value.trim()
      || value.includes("\\") || /[\x00%:#?]/.test(value)) return false;
  const body = directory && value.endsWith("/") ? value.slice(0, -1) : value;
  return body.split("/").every(part => part.length && part !== "." && part !== "..");
}

function matches(path, ownership) {
  return ownership.endsWith("/") ? path.startsWith(ownership) : path === ownership;
}

function overlaps(left, right) {
  return matches(left, right) || matches(right, left);
}

function arrayOfStrings(value, where, accept = () => true) {
  invariant(Array.isArray(value), where + " must be an array");
  invariant(value.every(x => typeof x === "string" && x.length > 0 && accept(x)), where + " has an invalid entry");
  invariant(new Set(value).size === value.length, where + " has duplicate entries");
}

function validCheck(check) {
  return BROWSER_CHECKS.includes(check);
}

function validBackendTest(path) {
  return pathIsValid(path) && /^backend\/tests\/(?:[^/]+\/)*test_[^/]+\.py$/.test(path);
}

function validNodeTest(path) {
  return pathIsValid(path) && /^tools\/[^/]+\.test\.mjs$/.test(path);
}

function buildCommandOwners(suites, direct) {
  const collected = new Map();
  const add = (path, check) => {
    invariant(typeof path === "string" && pathIsValid(path) && path.endsWith(".browser.mjs"), "invalid browser command " + path);
    invariant(validCheck(check), "unknown logical browser check " + check);
    if (!collected.has(path)) collected.set(path, new Set());
    collected.get(path).add(check);
  };
  for (const entry of suites) {
    for (const [path] of entry.commands) {
      add(path, entry.suite);
      for (const nested of NESTED_BROWSER_SCRIPTS[path] ?? []) add(nested, entry.suite);
    }
  }
  for (const [path, checks] of Object.entries(direct)) {
    for (const check of checks) add(path, check);
  }
  return Object.fromEntries([...collected].sort(([l], [r]) => l.localeCompare(r))
    .map(([path, checks]) => [path, sorted(checks)]));
}

/** Independently audit all manifest commands and workflow-only commands. */
export function expectedBrowserCommandOwners(suites = BROWSER_SUITES, direct = directCommandOwners) {
  return buildCommandOwners(suites, direct);
}

export function readOwnershipManifest(repositoryRoot = root) {
  return JSON.parse(readFileSync(new URL("tools/ci-feature-ownership.json", repositoryRoot), "utf8"));
}

export function validateOwnershipManifest(manifest, expected = expectedBrowserCommandOwners()) {
  invariant(manifest && manifest.version === 1 && Array.isArray(manifest.features)
    && manifest.features.length > 0, "invalid manifest version or features");
  invariant(manifest.browserCommandOwners && typeof manifest.browserCommandOwners === "object"
    && !Array.isArray(manifest.browserCommandOwners), "missing browser command ownership");
  const features = new Map();
  const owned = [];
  const ownedRoutes = new Map();
  for (const feature of manifest.features) {
    invariant(feature && typeof feature.id === "string" && /^[a-z][a-z0-9-]*$/.test(feature.id),
      "invalid feature identifier");
    const id = feature.id;
    invariant(!features.has(id), "duplicate feature " + id);
    invariant(typeof feature.full === "boolean", id + " has no explicit full flag");
    arrayOfStrings(feature.paths, id + ".paths", x => pathIsValid(x, true));
    invariant(feature.paths.length > 0, id + " has no owned paths");
    arrayOfStrings(feature.dependsOn, id + ".dependsOn");
    arrayOfStrings(feature.browserChecks, id + ".browserChecks", validCheck);
    arrayOfStrings(feature.backendTests, id + ".backendTests", validBackendTest);
    arrayOfStrings(feature.nodeTests, id + ".nodeTests", validNodeTest);
    invariant(Array.isArray(feature.routeTests), id + ".routeTests must be an array");
    if (!feature.full) {
      invariant(feature.browserChecks.length > 0, id + " has no browser coverage");
      if (feature.paths.some(p => p.startsWith("backend/app/") || p.startsWith("backend/tools/"))) {
        invariant(feature.backendTests.length > 0, id + " owns backend code without backend test evidence");
      }
    }
    const routePaths = new Set();
    for (const route of feature.routeTests) {
      invariant(route && typeof route.path === "string" && route.path.startsWith("/")
        && !route.path.includes("?") && !route.path.includes("#"), id + " has an invalid route");
      invariant(!routePaths.has(route.path), id + " has duplicate route " + route.path);
      routePaths.add(route.path);
      invariant(!ownedRoutes.has(route.path), "ambiguous route " + route.path + " also owned by " + ownedRoutes.get(route.path));
      ownedRoutes.set(route.path, id);
      arrayOfStrings(route.tests, id + " route " + route.path, validBackendTest);
      invariant(route.tests.length > 0, id + " route " + route.path + " has no test evidence");
      invariant(route.tests.every(path => feature.backendTests.includes(path)), id + " route test is not in backendTests");
    }
    for (const path of feature.paths) {
      const collision = owned.find(previous => overlaps(previous.path, path));
      invariant(!collision, "ambiguous path " + path + " overlaps " + collision?.path + " (" + collision?.id + ")");
      owned.push({ path, id });
    }
    features.set(id, feature);
  }
  const visiting = new Set(), checked = new Set();
  function visit(id) {
    if (checked.has(id)) return;
    invariant(!visiting.has(id), "dependency cycle at " + id);
    invariant(features.has(id), "unknown dependency " + id);
    visiting.add(id);
    for (const dependency of features.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    checked.add(id);
  }
  for (const id of features.keys()) visit(id);

  for (const [path, checks] of Object.entries(manifest.browserCommandOwners)) {
    invariant(pathIsValid(path) && path.endsWith(".browser.mjs"), "invalid browser command path " + path);
    invariant(!owned.some(item => matches(path, item.path)), "ambiguous browser command feature ownership for " + path);
    arrayOfStrings(checks, "browser command " + path, validCheck);
    invariant(checks.length > 0, "no browser suite for command " + path);
    invariant(own(expected, path), "unexpected browser command declaration " + path);
    invariant(JSON.stringify(sorted(checks)) === JSON.stringify(sorted(expected[path])), "wrong logical suites for " + path);
  }
  for (const path of Object.keys(expected)) invariant(own(manifest.browserCommandOwners, path), "unowned browser command " + path);
  return manifest;
}

/** Directory patterns use an explicit trailing slash and match nested descendants only. */
export function featureForPath(manifest, path) {
  const owners = manifest.features.filter(f => f.paths.some(p => matches(path, p)));
  invariant(owners.length <= 1, "ambiguous changed path " + path);
  return owners[0];
}

/** Dependencies are inputs: a change in an input also affects all consumers. */
export function withFeatureDependents(manifest, start) {
  const result = new Set(start);
  const queue = [...start];
  for (let i = 0; i < queue.length; i++) {
    for (const f of manifest.features) {
      if (f.dependsOn.includes(queue[i]) && !result.has(f.id)) {
        result.add(f.id);
        queue.push(f.id);
      }
    }
  }
  return sorted(result);
}

function fullCoverage() {
  return { browserChecks: sorted(BROWSER_CHECKS), backend: "all", node: "all", web: true };
}

function normalizePath(value) {
  return typeof value === "string" && value.startsWith("./") ? value.slice(2) : value;
}

function coverageFromCurrentSelector(event, files) {
  const browser = affectedChecks({event, files});
  const gate = affectedGateScope({event, files});
  return {
    browserChecks: sorted(BROWSER_CHECKS.filter(check => browser.checks[check])),
    backend: gate.backend,
    node: gate.node,
    web: gate.web,
  };
}

export function unionCoverage(left, right) {
  return {
    browserChecks: union(left.browserChecks, right.browserChecks),
    backend: union(left.backend, right.backend),
    node: union(left.node, right.node),
    web: left.web || right.web,
  };
}

function coverageDelta(baseline, candidate) {
  const added = (before, after) => before === "all" ? [] : after === "all" ? "all" : after.filter(x => !before.includes(x));
  return {
    browserChecks: added(baseline.browserChecks, candidate.browserChecks),
    backend: added(baseline.backend, candidate.backend),
    node: added(baseline.node, candidate.node),
    web: !baseline.web && candidate.web,
  };
}

/**
 * The proposal may be broader or narrower than the existing selector, but
 * safeCoverage never removes anything. This is an advisory comparison only:
 * the CI workflows do not call this tool.
 */
export function simulateOwnership({ manifest, files, event = "pull_request", baseline } = {}) {
  try {
    const paths = Array.isArray(files) ? files.map(normalizePath) : [];
    const existing = baseline ?? coverageFromCurrentSelector(event, paths);
    validateOwnershipManifest(manifest);
    let features = [];
    const unknown = [], commands = new Set(), changed = new Set();
    for (const path of paths) {
      if (!pathIsValid(path)) { unknown.push(String(path)); continue; }
      const feature = featureForPath(manifest, path);
      if (feature) changed.add(feature.id);
      else if (own(manifest.browserCommandOwners, path)) {
        for (const check of manifest.browserCommandOwners[path]) commands.add(check);
      } else unknown.push(path);
    }
    features = withFeatureDependents(manifest, changed);
    let proposal;
    const full = event !== "pull_request" || !paths.length || unknown.length > 0
      || manifest.features.some(f => f.full && features.includes(f.id));
    if (full) proposal = fullCoverage();
    else {
      const selected = manifest.features.filter(f => features.includes(f.id));
      proposal = {
        browserChecks: sorted([...commands, ...selected.flatMap(f => f.browserChecks)]),
        backend: sorted(selected.flatMap(f => f.backendTests)),
        node: sorted(selected.flatMap(f => f.nodeTests)),
        web: paths.some(p => p.startsWith("client/")),
      };
    }
    const safeCoverage = unionCoverage(existing, proposal);
    return { auditOnly: true, features, unknown, baseline: existing, proposal, safeCoverage,
      additions: coverageDelta(existing, safeCoverage) };
  } catch (error) {
    const full = fullCoverage();
    return { auditOnly: true, features: [], unknown: [], failure: String(error?.message ?? error),
      baseline: full, proposal: full, safeCoverage: full, additions: coverageDelta(full, full) };
  }
}

function commandOwnersFromWorkflows(repositoryRoot) {
  const direct = {};
  for (const [path, suite] of Object.entries(workflowOwners)) {
    const text = readFileSync(new URL(path, repositoryRoot), "utf8");
    for (const match of text.matchAll(/tools\/[A-Za-z0-9_-]+\.browser\.mjs/g)) {
      const script = match[0];
      direct[script] = sorted([...(direct[script] ?? []), suite]);
    }
  }
  return direct;
}

/** Check that every declared path/test exists and route evidence is real text. */
export function auditRepository(manifest, repositoryRoot = root) {
  const workflowCommands = commandOwnersFromWorkflows(repositoryRoot);
  const expected = expectedBrowserCommandOwners(BROWSER_SUITES, workflowCommands);
  validateOwnershipManifest(manifest, expected);
  // Keep the standalone simulation's workflow-only snapshot current as well.
  invariant(JSON.stringify(expected) === JSON.stringify(expectedBrowserCommandOwners()),
    "workflow browser commands changed; update direct command ownership");
  function checkPath(path) {
    let stat;
    try { stat = statSync(new URL(path, repositoryRoot)); } catch { /* report a useful path */ }
    // Feedback #381: the generated test catalog is not stored in git; builds
    // generate it, so a clean checkout may not have it yet.
    if (path === "backend/app/test_suites_catalog.json" && !stat) return;
    invariant(path.endsWith("/") ? stat?.isDirectory() : stat?.isFile(), "declared path not found: " + path);
  }
  for (const f of manifest.features) {
    for (const path of [...f.paths, ...f.backendTests, ...f.nodeTests]) checkPath(path);
    for (const route of f.routeTests) {
      for (const test of route.tests) {
        const text = readFileSync(new URL(test, repositoryRoot), "utf8");
        invariant(text.includes(route.path), route.path + " has no explicit route reference in " + test);
      }
    }
  }
  for (const path of Object.keys(manifest.browserCommandOwners)) checkPath(path);
  return {
    features: manifest.features.length,
    browserCommands: Object.keys(manifest.browserCommandOwners).length,
    routes: manifest.features.reduce((count, f) => count + f.routeTests.length, 0),
  };
}

function runnerEstimate(checks) {
  const selected = LOBBY_MATRIX.filter(entry => checks.includes(entry.suite));
  return { lobbyJobs: selected.length, lobbyRunnerSeconds: selected.reduce((total, x) => total + x.seconds, 0) };
}

export function main(argv) {
  if (argv.includes("--help")) {
    console.log("Usage: node tools/ci-feature-ownership.mjs --audit | --files-from <filename|->");
    return;
  }
  if (argv.length === 1 && argv[0] === "--audit") {
    const inventory = auditRepository(readOwnershipManifest());
    console.log(JSON.stringify({auditOnly: true, inventory}, null, 2));
    return;
  }
  invariant(argv.length === 2 && argv[0] === "--files-from", "expected --audit or --files-from");
  let report;
  try {
    const manifest = readOwnershipManifest();
    auditRepository(manifest);
    const files = readFileSync(argv[1] === "-" ? 0 : argv[1], "utf8").split(/\r?\n/).filter(Boolean);
    report = simulateOwnership({manifest, files});
  } catch (error) {
    // Inventory errors are fatal for --audit, but a simulation always reports
    // an explicit full-coverage recommendation rather than an absent result.
    const full = fullCoverage();
    report = {auditOnly: true, features: [], unknown: [], failure: String(error?.message ?? error),
      baseline: full, proposal: full, safeCoverage: full, additions: coverageDelta(full, full)};
  }
  report.baselineEstimate = runnerEstimate(report.baseline.browserChecks);
  report.safeEstimate = runnerEstimate(report.safeCoverage.browserChecks);
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
