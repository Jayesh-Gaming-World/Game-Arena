#!/usr/bin/env node
// Checks that the static test catalog generator runs cleanly and writes a valid
// catalog, without comparing it to the committed backend/app/test_suites_catalog.json
// (feedback #379). Pull requests never commit the catalog; the post-merge job on
// main (.github/workflows/test-catalog-post-merge.yml) regenerates it. So a pull
// request only has to prove that the generator still works on its tree.
//
//   node tools/check-test-catalog.mjs
//
// The catalog is generated into a temporary directory, so the committed file is
// never written. Exit 0 = generator ran and the output is valid, 1 = failure.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CATALOG_PATH = "backend/app/test_suites_catalog.json";
const GENERATOR = fileURLToPath(new URL("./generate-test-catalog.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Returns a list of problems with a generated catalog (empty when valid). */
export function validateCatalog(catalog, { suiteTypeIds } = {}) {
  const problems = [];
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) return ["catalog is not a JSON object"];
  if (typeof catalog.repository !== "string" || !catalog.repository) problems.push("repository is missing");
  if (!Array.isArray(catalog.suite_types) || catalog.suite_types.length === 0) problems.push("suite_types is missing or empty");
  if (!Array.isArray(catalog.suites)) return [...problems, "suites is not an array"];
  if (catalog.suites.length === 0) problems.push("suites is empty");
  const names = new Set();
  let total = 0;
  for (const suite of catalog.suites) {
    const name = suite?.suite_name;
    if (typeof name !== "string" || !name) { problems.push("a suite has no suite_name"); continue; }
    if (names.has(name)) problems.push("duplicate suite " + name);
    names.add(name);
    if (!Array.isArray(suite.tests)) { problems.push(name + ": tests is not an array"); continue; }
    if (suite.test_count !== suite.tests.length) {
      problems.push(name + ": test_count " + suite.test_count + " does not match " + suite.tests.length + " tests");
    }
    if (suiteTypeIds && !suiteTypeIds.has(suite.suite_type)) problems.push(name + ": unknown suite_type " + suite.suite_type);
    for (const t of suite.tests) {
      if (typeof t?.test_id !== "string" || !t.test_id) problems.push(name + ": a test has no test_id");
      if (typeof t?.file_path !== "string" || !t.file_path) problems.push(name + ": a test has no file_path");
    }
    total += suite.tests.length;
  }
  if (catalog.total_suites !== catalog.suites.length) {
    problems.push("total_suites " + catalog.total_suites + " does not match " + catalog.suites.length + " suites");
  }
  if (catalog.total_tests !== total) problems.push("total_tests " + catalog.total_tests + " does not match " + total + " tests");
  return problems;
}

/** Runs the generator into a temp file and validates the result. */
export function checkGeneratedCatalog({ repoRoot = REPO_ROOT, generator = GENERATOR } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "test-catalog-check-"));
  const out = join(dir, "test_suites_catalog.json");
  try {
    const run = spawnSync(process.execPath, [generator, out], { cwd: repoRoot, encoding: "utf8" });
    if (run.status !== 0) {
      return { ok: false, problems: ["generator exited with status " + run.status + ": " + String(run.stderr || run.stdout).trim().slice(0, 2000)] };
    }
    let catalog;
    try {
      catalog = JSON.parse(readFileSync(out, "utf8"));
    } catch (err) {
      return { ok: false, problems: ["generator output is not valid JSON: " + err.message] };
    }
    const suiteTypeIds = Array.isArray(catalog?.suite_types)
      ? new Set(catalog.suite_types.map((t) => t?.id))
      : undefined;
    const problems = validateCatalog(catalog, { suiteTypeIds });
    return { ok: problems.length === 0, problems, catalog, stdout: String(run.stdout).trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkGeneratedCatalog();
  if (!result.ok) {
    for (const p of result.problems) console.log("::error title=Test catalog generator::" + p.replace(/\r?\n/g, " "));
    console.error("Test catalog generator check failed:\n- " + result.problems.join("\n- "));
    process.exit(1);
  }
  console.log(
    "Test catalog generator check passed: " + result.catalog.total_suites + " suites, " +
      result.catalog.total_tests + " tests (generated to a temporary file; the committed " + CATALOG_PATH +
      " is owned by the post-merge job on main).",
  );
}
