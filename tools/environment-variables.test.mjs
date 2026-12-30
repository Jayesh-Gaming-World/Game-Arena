import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { affectedGateScope } from "./ci-affected-checks.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const self = "tools/environment-variables.test.mjs";
const doc = "docs/PROJECT_SETUP_PLAYBOOK.md";

// Standard variables supplied by the operating system, runtime, or CI platform.
const PLATFORM = new Set([
  "CI", // GitHub Actions and other CI systems mark automated runs.
  "NODE_ENV", // Node runtime mode.
  "PATH", // Operating-system executable search path.
  "HOME", // Operating-system home directory.
  "TMPDIR", // Operating-system temporary directory.
]);

const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const Q = "[\\x22\\x27\\x60]";

function isUnitTest(file) {
  return /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ||
    file.startsWith("backend/tests/");
}

function pythonReads(source, add) {
  const constants = new Map();
  for (const m of source.matchAll(new RegExp(
    "^\\s*(" + NAME + ")\\s*=\\s*" + Q + "(" + NAME + ")" + Q + "\\s*(?:#.*)?$", "gm"))) {
    constants.set(m[1], m[2]);
  }
  const access = [
    "\\bos\\.environ(?:\\.get|\\.pop|\\.setdefault)?\\s*[\\[(]\\s*",
    "(?<![\\w.])(?:os\\.)?getenv\\s*\\(\\s*",
  ];
  for (const prefix of access) {
    for (const m of source.matchAll(new RegExp(
      prefix + "(?:" + Q + "(" + NAME + ")" + Q + "|(" + NAME + ")\\s*[\\],)])", "g"))) {
      const rest = source.slice(m.index + m[0].length);
      if (rest.startsWith("]") && /^\s*\]\s*=(?!=)/.test(rest)) continue; // Assignment only, not a read.
      if (m[1]) add(m[1]);
      else if (constants.has(m[2])) add(constants.get(m[2]));
    }
  }
  for (const m of source.matchAll(new RegExp(
    Q + "(" + NAME + ")" + Q + "\\s+(?:not\\s+)?in\\s+os\\.environ\\b", "g"))) add(m[1]);

  // Helpers such as auth.py's _env(name), which wrap an environment read.
  const helpers = new Set(["_env", "_allowlist"]);
  for (const m of source.matchAll(
    /^def\s+(\w+)\s*\(\s*(\w+)[^)]*\)[^:\n]*:\s*\n(?:[ \t]+[^\n]*\n?|[ \t]*\n){0,4}/gm)) {
    const wrapper = new RegExp(
      "(?:os\\.environ(?:\\.get)?\\s*[\\[(]|(?:os\\.)?getenv\\s*\\()\\s*" + m[2] + "\\s*[\\],)]");
    if (wrapper.test(m[0])) helpers.add(m[1]);
  }
  for (const helper of helpers) {
    for (const m of source.matchAll(new RegExp(
      "(?<![\\w.])" + helper + "\\s*\\(\\s*" + Q + "([A-Z][A-Z0-9_]*)" + Q, "g"))) add(m[1]);
  }
}

function scriptReads(file, source, add) {
  for (const m of source.matchAll(
    /(?<![\w$])(?:process\.env|import\.meta\.env|(?:env|environment|childEnv|processEnv))\s*(?:\?\.|\.)\s*([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const prefix = m[0];
    if (prefix.startsWith("import.meta.env")) {
      add(m[1]);
    } else if (prefix.startsWith("process.env")) {
      add(m[1]);
    } else if (/^[A-Z][A-Z0-9_]*$/.test(m[1])) {
      add(m[1]);
    }
  }
  for (const m of source.matchAll(new RegExp(
    "(?<![\\w$])(?:process\\.env|import\\.meta\\.env|env|environment)\\s*\\[\\s*" +
    Q + "(" + NAME + ")" + Q + "\\s*\\]", "g"))) add(m[1]);
  // Environment names stored in constants and used as keys into the environment.
  for (const m of source.matchAll(
    /(?<![\w$])(?:process\.env|import\.meta\.env|env)\s*\[\s*([A-Z][A-Z0-9_]*)\s*\]/g)) {
    const declaration = new RegExp("\\b" + m[1] + "\\s*=\\s*" + Q + "(" + NAME + ")" + Q);
    const constant = source.match(declaration);
    if (constant) add(constant[1]);
  }
  for (const m of source.matchAll(
    /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:process\.env|import\.meta\.env)\b/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split(/[:=]/)[0].trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) add(name);
    }
  }
}

function workflowReads(source, add) {
  for (const m of source.matchAll(
    /\b(?:secrets|vars)\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\])/g)) {
    add(m[1] || m[2]);
  }
  if (/\bgithub\.token\b/.test(source)) add("GITHUB_TOKEN");
  for (const m of source.matchAll(/\$\{\{[^}]*?\benv\.([A-Za-z_][A-Za-z0-9_]*)/g)) add(m[1]);

  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i].match(/^(\s*)env:\s*(?:#.*)?$/);
    if (!start) continue;
    const indent = start[1].length;
    let childIndent = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const level = line.match(/^\s*/)[0].length;
      if (level <= indent) break;
      if (childIndent < 0) childIndent = level;
      if (level !== childIndent) continue;
      const key = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/);
      if (key) add(key[1]);
    }
  }
  // Reusable workflows declare the secrets and variables callers pass in.
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i].match(/^(\s*)secrets:\s*(?:#.*)?$/);
    if (!start) continue;
    const indent = start[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim() || /^\s*#/.test(line)) continue;
      if (line.match(/^\s*/)[0].length <= indent) break;
      const key = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*:/);
      if (key) add(key[1]);
    }
  }
}

export function readEnvironment(file, source) {
  const found = new Set();
  const add = (name) => found.add(name);
  if (file.endsWith(".py") || file === "tools/send-collab-pr") pythonReads(source, add);
  else if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)) scriptReads(file, source, add);
  else if (file.startsWith(".github/") && /\.ya?ml$/.test(file)) workflowReads(source, add);

  if (file.endsWith(".sh") || file === "tools/send-collab-pr" ||
      file === "docker-compose.yml" || file === "Dockerfile") {
    // Shell parameters with a default or an unset-variable check are inputs.
    for (const m of source.matchAll(/\$\{([A-Z][A-Z0-9_]*):?[-+?=]/g)) add(m[1]);
  }
  return found;
}

function trackedFiles() {
  return [...new Set(execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\0").filter(Boolean))];
}

function selected(file) {
  if (file === self || !existsSync(join(root, file))) return false;
  if (file.startsWith("backend/") && file.endsWith(".py")) return true;
  if (isUnitTest(file)) return false; // Other unit tests contain synthetic environment fixtures.
  if (/^(client|tools)\//.test(file)) {
    return /\.(?:py|[cm]?[jt]s|[jt]sx|sh)$/.test(file) || file === "tools/send-collab-pr";
  }
  return (file.startsWith(".github/") && /\.ya?ml$/.test(file)) ||
    file === "docker-compose.yml" || file === "Dockerfile";
}

function withoutComments(file, source) {
  if (/\.(?:py|sh|ya?ml)$/.test(file) || file.startsWith(".github/")) {
    return source.split("\n").map((line) => /^\s*#/.test(line) ? "" : line).join("\n");
  }
  return source.split("\n").map((line) => /^\s*(?:\/\/|\*|\/\*)/.test(line) ? "" : line).join("\n");
}

export function scanRepository() {
  const usage = new Map();
  for (const file of trackedFiles().filter(selected)) {
    const source = withoutComments(file, readFileSync(join(root, file), "utf8"));
    for (const name of readEnvironment(file, source)) {
      if (!usage.has(name)) usage.set(name, new Set());
      usage.get(name).add(file);
    }
  }
  return usage;
}

export function documentedVariables(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^### 7\.2\s/.test(line));
  assert.notEqual(start, -1, "Section 7.2 is missing from " + doc);
  const names = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(line)) break;
    if (!line.startsWith("|")) continue;
    const first = line.split("|")[1].trim();
    if (first === "Name" || /^:?-+:?$/.test(first)) continue;
    // Angle brackets mark a documented placeholder, not a concrete variable name.
    const match = first.match(/^\x60(<[A-Z][A-Z0-9_]*>|[A-Za-z_][A-Za-z0-9_]*)\x60$/);
    assert.ok(match, "Expected one variable name in the first column: " + first);
    names.push(match[1]);
  }
  return names;
}

export function missingVariables(usage, documented) {
  const known = new Set(documented);
  const missing = [];
  for (const [name, files] of usage) {
    if (!known.has(name) && !PLATFORM.has(name)) {
      missing.push(name + " (" + [...files].sort().join(", ") + ")");
    }
  }
  return missing.sort();
}

test("every environment variable read by the code is documented in section 7.2", () => {
  const documented = documentedVariables(readFileSync(join(root, doc), "utf8"));
  assert.ok(documented.length > 0, "The environment variable table is empty");
  assert.equal(new Set(documented).size, documented.length, "Duplicate environment variable rows");
  assert.deepEqual(missingVariables(scanRepository(), documented), [],
    "Document these environment variables in " + doc + " section 7.2");
});

test("environment scanner recognizes backend, client, tool and workflow reads", () => {
  const usage = new Map();
  const samples = [
    ["backend/app/example.py", [
      'A_ENV = "BACKEND_CONSTANT"',
      'a = os.environ.get("BACKEND_GET")',
      'b = os.environ["BACKEND_INDEX"]',
      "c = os.getenv('BACKEND_GETENV')",
      "d = os.environ.get(A_ENV)",
      'os.environ["BACKEND_WRITE_ONLY"] = "example"',
      'e = _env("BACKEND_HELPER")',
      'f = "BACKEND_MEMBERSHIP" in os.environ',
    ].join("\n")],
    ["client/src/example.ts", "import.meta.env.VITE_EXAMPLE; process.env.EXPO_PUBLIC_EXAMPLE;"],
    ["tools/example.mjs", 'process.env.TOOL_EXAMPLE; process.env["TOOL_BRACKET"]; env.TOOL_ALIAS;'],
    [".github/workflows/example.yml", [
      "env:",
      "  WORKFLOW_LOCAL: example",
      "  OTHER: " + "$" + "{{ secrets.WORKFLOW_SECRET }}",
      "  THIRD: " + "$" + "{{ vars['WORKFLOW_VARIABLE'] }}",
    ].join("\n")],
  ];
  for (const [file, source] of samples) {
    for (const name of readEnvironment(file, source)) usage.set(name, new Set([file]));
  }
  const expected = [
    "BACKEND_CONSTANT", "BACKEND_GET", "BACKEND_GETENV", "BACKEND_HELPER",
    "BACKEND_INDEX", "BACKEND_MEMBERSHIP", "EXPO_PUBLIC_EXAMPLE", "OTHER",
    "THIRD", "TOOL_ALIAS", "TOOL_BRACKET", "TOOL_EXAMPLE", "VITE_EXAMPLE",
    "WORKFLOW_LOCAL", "WORKFLOW_SECRET", "WORKFLOW_VARIABLE",
  ];
  assert.deepEqual([...usage.keys()].sort(), expected);

  const q = (s) => String.fromCharCode(96) + s + String.fromCharCode(96);
  const markdown = [
    "### 7.2 Environment variables",
    "| Name | What it's for |",
    "| --- | --- |",
    ...expected.slice(1).map((name) => "| " + q(name) + " | Example |"),
    "## 8. Next section",
    "| " + q(expected[0]) + " | Outside section 7.2 |",
  ].join("\n");
  const documented = documentedVariables(markdown);
  assert.deepEqual(missingVariables(usage, documented),
    ["BACKEND_CONSTANT (backend/app/example.py)"]);
  assert.deepEqual(missingVariables(usage, expected), []);
  assert.deepEqual(missingVariables(new Map([["CI", new Set(["tools/example.mjs"])]]), []), []);
});

test("pull request CI checks environment documentation for backend, client and workflow changes", () => {
  for (const file of ["backend/app/db.py", "client/src/BuildInfo.tsx", ".github/workflows/browser-tests.yml", "tools/rules-sha.mjs", doc]) {
    const scope = affectedGateScope({ files: [file] });
    assert.ok(scope.node === "all" || scope.node.includes(self), file);
  }
});
