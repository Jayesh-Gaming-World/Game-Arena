import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./verify-cache-header-results.py", import.meta.url));

function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), "backend-cache-results-"));
  try {
    const target = join(dir, "tools", "verify-cache-header-results.py");
    const source = join(dir, "backend", "tests", "test_cache_headers.py");
    mkdirSync(dirname(target), { recursive: true });
    mkdirSync(dirname(source), { recursive: true });
    copyFileSync(script, target);
    writeFileSync(source, "def test_cache(): pass\ndef test_headers(): pass\n");
    const report = join(dir, "results.xml");
    const cases = [
      ...Array.from({ length: 12 }, (_, i) => ({
        cls: "tests.test_cache_headers",
        name: `test_cache[${i}]`,
      })),
      { cls: "tests.test_cache_headers", name: "test_headers" },
    ];
    const execute = (rows, { write = true, xml } = {}) => {
      if (write) {
        writeFileSync(
          report,
          xml ?? `<testsuites><testsuite>${rows.map(({ cls, name, outcome = "" }) =>
            `<testcase classname="${cls}" name="${name}">${outcome}</testcase>`
          ).join("")}</testsuite></testsuites>`,
        );
      }
      const result = spawnSync("python3", [target, report], { encoding: "utf8" });
      assert.ifError(result.error);
      return result;
    };
    run(cases, execute);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("full-run JUnit cache guard accepts all expected cases and ignores unrelated tests", () => {
  fixture((cases, execute) => {
    const result = execute([...cases, {
      cls: "tests.test_other", name: "test_other", outcome: "<skipped/>",
    }]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Verified all 13/);
  });
});

test("full-run JUnit cache guard rejects missing or incomplete results", () => {
  fixture((cases, execute) => {
    for (const outcome of [execute([], { write: false }), execute([]), execute(cases.slice(1))]) {
      assert.notEqual(outcome.status, 0);
    }
    const wrong = cases.map((item) =>
      item.name === "test_headers" ? { ...item, name: "test_cache[12]" } : item
    );
    assert.match(execute(wrong).stderr, /Missing cache-header tests: test_headers/);
    assert.notEqual(execute([], { xml: "<broken" }).status, 0);
  });
});

test("full-run JUnit cache guard rejects duplicate, skipped, failing and errored cache cases", () => {
  fixture((cases, execute) => {
    assert.match(execute([...cases, cases[0]]).stderr, /duplicate/);
    for (const outcome of ["skipped", "failure", "error"]) {
      const result = execute([{ ...cases[0], outcome: `<${outcome}/>` }, ...cases.slice(1)]);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(outcome));
    }
  });
});
