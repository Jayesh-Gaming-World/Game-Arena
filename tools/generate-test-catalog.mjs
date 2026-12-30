#!/usr/bin/env node
// Static test catalog generator for Game Arena's Developer > Test Suites dashboard.
// Extracts every backend pytest test, Node unit test, and Playwright browser test
// with its plain-English description, file path, 1-based line number, and GitHub link.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REPOSITORY = "Jayesh-Gaming-World/Game-Arena";
export const DEFAULT_REF = "main";

export const SUITE_TYPES = [
  { id: "backend", label: "Backend" },
  { id: "unit", label: "Unit" },
  { id: "ui", label: "UI" },
  { id: "multiplayer", label: "Multiplayer" },
  { id: "performance", label: "Performance" },
  { id: "rules_infra", label: "Rules / Infra" },
];

export const SUITE_TYPE_LABELS = Object.fromEntries(SUITE_TYPES.map((t) => [t.id, t.label]));

// Canonical CI suite definitions mapped to their test type, workflow, and source files.
export const SUITE_DEFINITIONS = [
  {
    suite_name: "security",
    suite_type: "backend",
    workflow_name: "Lobby startup",
    description: "Backend FastAPI, Postgres, auth, economy, feedback, and cache-header pytest suite.",
    kind: "pytest",
    globDir: "backend/tests",
  },
  {
    suite_name: "Node unit tests",
    suite_type: "unit",
    workflow_name: "Lobby startup",
    description: "Node built-in unit tests covering client models, rules, CI planners, and docs.",
    kind: "node_all",
    globDir: "tools",
  },
  {
    suite_name: "Lobby smoke",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright smoke check of the exported lobby shell and core navigation.",
    kind: "browser",
    files: ["tools/dialogs.browser.mjs"],
  },
  {
    suite_name: "Dialog regressions",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright regression checks for lobby dialogs, focus traps, and dismissal.",
    kind: "browser",
    files: ["tools/dialogs.browser.mjs"],
  },
  {
    suite_name: "Fast Hoops UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright UI and gameplay verification for Fast Hoops.",
    kind: "browser",
    files: ["tools/fast-hoops.browser.mjs"],
  },
  {
    suite_name: "Fast Hoops idle UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright idle camera, court rendering, and layout checks for Fast Hoops.",
    kind: "browser",
    files: ["tools/hoops-idle.browser.mjs"],
  },
  {
    suite_name: "Hyper Puck UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright idle rendering and comfort checks for Hyper Puck.",
    kind: "browser",
    files: ["tools/hyperpuck-idle.browser.mjs", "tools/hyperpuck-comfort.browser.mjs"],
  },
  {
    suite_name: "Hyper Puck V2 UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright UI verification for Hyper Puck V2.",
    kind: "browser",
    files: ["tools/hyper-puck-v2.browser.mjs"],
  },
  {
    suite_name: "Strike Zone UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright camera and gameplay UI verification for Strike Zone bowling.",
    kind: "browser",
    files: ["tools/strike-camera.browser.mjs"],
  },
  {
    suite_name: "Turbo Rush UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright idle rendering and Garage UI verification for Turbo Rush.",
    kind: "browser",
    files: ["tools/turbo-idle.browser.mjs", "tools/garage.browser.mjs"],
  },
  {
    suite_name: "Turbo Tracks UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright track selection and rendering checks for Turbo Rush.",
    kind: "browser",
    files: ["tools/turbo-tracks.browser.mjs"],
  },
  {
    suite_name: "Hardcore UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright UI verification for Hardcore mode across supported games.",
    kind: "browser",
    files: ["tools/hardcore.browser.mjs"],
  },
  {
    suite_name: "Arena Shop UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright UI verification for the Arena Shop modal and purchases.",
    kind: "browser",
    files: ["tools/shop.browser.mjs"],
  },
  {
    suite_name: "Arena Boosts UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright UI verification for boosts, AC reload, Gamer ID, and AC Economy.",
    kind: "browser",
    files: [
      "tools/boosts.browser.mjs",
      "tools/arena-boost.browser.mjs",
      "tools/reload-ac.browser.mjs",
      "tools/gamer-id.browser.mjs",
      "tools/ac-economy.browser.mjs",
    ],
  },
  {
    suite_name: "Account Info UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright verification for account info, profile, and sign-out flows.",
    kind: "browser",
    files: ["tools/account-info.browser.mjs"],
  },
  {
    suite_name: "Active Players UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright verification for Developer Active Players presence UI.",
    kind: "browser",
    files: ["tools/active-players.browser.mjs"],
  },
  {
    suite_name: "Git Workflow UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright verification for Developer Git Workflow monitor UI.",
    kind: "browser",
    files: ["tools/git-workflow.browser.mjs"],
  },
  {
    suite_name: "Test Suites UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright verification for the Developer Test Suites dashboard on desktop, mobile, and landscape.",
    kind: "browser",
    files: ["tools/test-suites.browser.mjs", "tools/bot-actions.browser.mjs"],
  },
  {
    suite_name: "Agent Communication UI",
    suite_type: "ui",
    workflow_name: "Lobby startup",
    description: "Playwright verification for the Developer PR Inbox, Agent Collaboration and Agent Management dashboards on desktop, mobile, and landscape.",
    kind: "browser",
    files: ["tools/agent-communication.browser.mjs", "tools/agent-collaboration.browser.mjs", "tools/agent-management.browser.mjs"],
  },
  {
    suite_name: "browser",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright startup health, failure recovery, and production alias smoke check.",
    kind: "browser",
    files: ["tools/startup.browser.mjs"],
  },
  {
    suite_name: "two-players",
    suite_type: "multiplayer",
    workflow_name: "Browser tests",
    description: "Two-browser live multiplayer duel, queue, join notice, and Turbo Live checks.",
    kind: "browser",
    files: [
      "tools/multiplayer.browser.mjs",
      "tools/club-join-notice.browser.mjs",
      "tools/club-duel-final.browser.mjs",
      "tools/turbo-live.browser.mjs",
    ],
  },
  {
    suite_name: "game-performance",
    suite_type: "performance",
    workflow_name: "Lobby startup",
    description: "TypeScript typecheck plus game loading, medium-quality, and performance budget tests.",
    kind: "node_files",
    files: [
      "tools/game-loading.test.mjs",
      "tools/game-performance.test.mjs",
      "tools/loading-gate.test.mjs",
      "tools/medium-quality.test.mjs",
      "tools/bowling.test.mjs",
    ],
  },
  {
    suite_name: "Lobby startup performance",
    suite_type: "performance",
    workflow_name: "Browser tests",
    description: "Playwright startup timing budget and Developer Performance dashboard checks.",
    kind: "browser",
    files: ["tools/lobby-startup.browser.mjs"],
  },
  {
    suite_name: "enforce-rules",
    suite_type: "rules_infra",
    workflow_name: "Lobby startup",
    description: "Enforces PR title feedback IDs, Feedback/Lifecycle-Owner headers, and protected paths.",
    kind: "script",
    files: ["tools/check_pr_rules.mjs"],
  },
  {
    suite_name: "watchdog",
    suite_type: "rules_infra",
    workflow_name: "Lobby startup",
    description: "Unit tests for lobby startup watchdog and automatic Vercel rollback logic.",
    kind: "node_files",
    files: ["tools/startup.test.mjs", "tools/rollback.test.mjs"],
  },
  {
    suite_name: "plan",
    suite_type: "rules_infra",
    workflow_name: "Lobby startup",
    description: "Path-scoped CI planner that computes the dynamic browser test matrix.",
    kind: "script",
    files: ["tools/ci-affected-checks.mjs"],
  },
  {
    suite_name: "preview",
    suite_type: "rules_infra",
    workflow_name: "Isolated PR preview",
    description: "Builds and validates the isolated pull request preview deployment.",
    kind: "script",
    files: [".github/workflows/isolated-preview.yml"],
  },
  {
    suite_name: "Agent Skillset UI",
    suite_type: "ui",
    workflow_name: "Browser tests",
    description: "Playwright verification for the Developer Agent Skillset portal on desktop, mobile, and landscape.",
    kind: "browser",
    files: ["tools/agent-skillset.browser.mjs"],
  },
];

export function githubBlobUrl(filePath, lineNumber, ref = DEFAULT_REF) {
  const clean = String(filePath || "").replace(/^\/+/, "");
  if (!clean) return "";
  const suffix = lineNumber && Number(lineNumber) > 0 ? `#L${Number(lineNumber)}` : "";
  return `https://github.com/${REPOSITORY}/blob/${ref}/${clean}${suffix}`;
}

export function humanizeTestName(rawName, filePath = "") {
  const clean = String(rawName || "")
    .replace(/^test_/, "")
    .replace(/^Test/, "")
    .replace(/::/g, " — ")
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Verifies behavior in " + basename(filePath || "test file") + ".";
  const lowered = clean.replace(/\b([A-Z][a-z]+)\b/g, (m) => m.toLowerCase());
  const sentence = lowered.charAt(0).toUpperCase() + lowered.slice(1);
  const base = basename(filePath || "")
    .replace(/^test_/, "")
    .replace(/\.(py|test\.mjs|browser\.mjs|mjs)$/, "")
    .replace(/[_-]+/g, " ")
    .trim();
  const endsWithPunct = /[.!?]$/.test(sentence);
  const body = endsWithPunct ? sentence : sentence + ".";
  if (base && !sentence.toLowerCase().includes(base.toLowerCase())) {
    return `Verifies ${body.charAt(0).toLowerCase() + body.slice(1)} (${base})`;
  }
  return `Verifies ${body.charAt(0).toLowerCase() + body.slice(1)}`;
}

function firstDocstringSentence(raw) {
  const cleaned = String(raw || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 220 ? cleaned.slice(0, 217).trimEnd() + "..." : cleaned;
}

export function extractPytestTests(source, relPath) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const tests = [];
  let currentClass = null;
  let currentClassIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;
    if (currentClass && indent <= currentClassIndent && !trimmed.startsWith("@")) {
      currentClass = null;
      currentClassIndent = -1;
    }

    const classMatch = line.match(/^(\s*)class\s+(Test[A-Za-z0-9_]+)\b/);
    if (classMatch) {
      currentClass = classMatch[2];
      currentClassIndent = classMatch[1].length;
      continue;
    }

    const fnMatch = line.match(/^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/);
    if (!fnMatch) continue;
    const fnIndent = fnMatch[1].length;
    const fnName = fnMatch[2];
    const qualified = currentClass && fnIndent > currentClassIndent ? `${currentClass}::${fnName}` : fnName;
    const lineNumber = i + 1;

    // Advance past the signature's closing colon to look for a docstring on the first body line.
    let sigEnd = i;
    while (sigEnd < lines.length && !lines[sigEnd].includes(":")) {
      sigEnd++;
    }
    let docstring = "";
    let bodyIdx = sigEnd + 1;
    while (bodyIdx < lines.length && (!lines[bodyIdx].trim() || lines[bodyIdx].trim().startsWith("#"))) {
      bodyIdx++;
    }
    if (bodyIdx < lines.length) {
      const bodyLine = lines[bodyIdx];
      const bodyIndent = bodyLine.length - bodyLine.trimStart().length;
      const bodyTrim = bodyLine.trim();
      const tripleMatch = bodyTrim.match(/^[rRuUfF]?("""|''')([\s\S]*)/);
      if (bodyIndent > fnIndent && tripleMatch) {
        const quote = tripleMatch[1];
        const rest = tripleMatch[2];
        const endIdx = rest.indexOf(quote);
        if (endIdx >= 0) {
          docstring = firstDocstringSentence(rest.slice(0, endIdx));
        } else {
          const collected = [rest];
          for (let j = bodyIdx + 1; j < Math.min(lines.length, bodyIdx + 20); j++) {
            const closeAt = lines[j].indexOf(quote);
            if (closeAt >= 0) {
              collected.push(lines[j].slice(0, closeAt));
              break;
            }
            collected.push(lines[j]);
          }
          docstring = firstDocstringSentence(collected.join(" "));
        }
      }
    }

    tests.push({
      test_id: `${relPath}::${qualified}`,
      test_name: qualified,
      description: docstring || humanizeTestName(qualified, relPath),
      file_path: relPath,
      line_number: lineNumber,
      github_url: githubBlobUrl(relPath, lineNumber),
    });
  }
  return tests;
}

function unescapeJsString(raw) {
  return String(raw || "")
    .replace(/\\n/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\(['"`\\])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractNodeTests(source, relPath) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const tests = [];
  const describeStack = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.length - line.trimStart().length;
    while (describeStack.length && indent <= describeStack[describeStack.length - 1].indent && line.trim() === "});") {
      describeStack.pop();
    }

    const descMatch = line.match(/\bdescribe\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/);
    if (descMatch) {
      describeStack.push({ title: unescapeJsString(descMatch[2]), indent });
      continue;
    }

    const testMatch = line.match(/\b(?:test|it)(?:\.(?:only|skip|todo))?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/);
    if (!testMatch) continue;
    const rawTitle = unescapeJsString(testMatch[2]);
    const prefix = describeStack.map((d) => d.title).join(" › ");
    const fullName = prefix ? `${prefix} › ${rawTitle}` : rawTitle;
    const lineNumber = i + 1;
    const description = fullName.charAt(0).toUpperCase() + fullName.slice(1) + (/[.!?]$/.test(fullName) ? "" : ".");
    tests.push({
      test_id: `${relPath}::${fullName}`,
      test_name: fullName,
      description,
      file_path: relPath,
      line_number: lineNumber,
      github_url: githubBlobUrl(relPath, lineNumber),
    });
  }
  return tests;
}

export function extractBrowserTests(source, relPath) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const tests = [];

  // Look for explicit test(...) or check(...) or async function testXxx / verifyXxx / checkXxx / exerciseXxx.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const explicit = line.match(/\b(?:test|step|check)\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/);
    if (explicit) {
      const title = unescapeJsString(explicit[2]);
      const lineNumber = i + 1;
      tests.push({
        test_id: `${relPath}::${title}`,
        test_name: title,
        description: title.charAt(0).toUpperCase() + title.slice(1) + (/[.!?]$/.test(title) ? "" : "."),
        file_path: relPath,
        line_number: lineNumber,
        github_url: githubBlobUrl(relPath, lineNumber),
      });
      continue;
    }

    const fnMatch = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+((?:test|check|verify|exercise|run|assert)[A-Z_][A-Za-z0-9_]*)\s*\(/);
    if (fnMatch) {
      const fnName = fnMatch[1];
      const lineNumber = i + 1;
      // Check immediately preceding comment line(s) for a human description.
      let comment = "";
      if (i > 0 && lines[i - 1].trim().startsWith("//")) {
        comment = lines[i - 1].trim().replace(/^\/\/\s*/, "");
      }
      tests.push({
        test_id: `${relPath}::${fnName}`,
        test_name: fnName,
        description: comment || humanizeTestName(fnName, relPath),
        file_path: relPath,
        line_number: lineNumber,
        github_url: githubBlobUrl(relPath, lineNumber),
      });
    }
  }

  // Fallback: represent the browser script itself using its top comment as description.
  if (tests.length === 0) {
    const topComments = [];
    for (let i = 0; i < Math.min(lines.length, 15); i++) {
      const t = lines[i].trim();
      if (t.startsWith("#!")) continue;
      if (t.startsWith("//")) {
        topComments.push(t.replace(/^\/\/\s*/, ""));
      } else if (t) {
        break;
      }
    }
    const base = basename(relPath, ".browser.mjs");
    tests.push({
      test_id: `${relPath}::${base}`,
      test_name: base,
      description: firstDocstringSentence(topComments.join(" ")) || humanizeTestName(base, relPath),
      file_path: relPath,
      line_number: 1,
      github_url: githubBlobUrl(relPath, 1),
    });
  }
  return tests;
}

export function extractScriptSummary(source, relPath, fallbackDescription) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const topComments = [];
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    const t = lines[i].trim();
    if (t.startsWith("#!")) continue;
    if (t.startsWith("//") || t.startsWith("#")) {
      topComments.push(t.replace(/^(?:\/\/|#)\s*/, ""));
    } else if (t) {
      break;
    }
  }
  const base = basename(relPath);
  return [{
    test_id: `${relPath}::${base}`,
    test_name: base,
    description: firstDocstringSentence(topComments.join(" ")) || fallbackDescription,
    file_path: relPath,
    line_number: 1,
    github_url: githubBlobUrl(relPath, 1),
  }];
}

export function buildCatalog(repoRoot) {
  const suites = [];

  for (const def of SUITE_DEFINITIONS) {
    let tests = [];
    if (def.kind === "pytest") {
      const dir = join(repoRoot, def.globDir);
      const files = readdirSync(dir)
        .filter((name) => name.startsWith("test_") && name.endsWith(".py"))
        .sort();
      for (const file of files) {
        const abs = join(dir, file);
        const rel = relative(repoRoot, abs).replace(/\\/g, "/");
        tests.push(...extractPytestTests(readFileSync(abs, "utf8"), rel));
      }
    } else if (def.kind === "node_all") {
      const dir = join(repoRoot, def.globDir);
      const files = readdirSync(dir)
        .filter((name) => name.endsWith(".test.mjs"))
        .sort();
      for (const file of files) {
        const abs = join(dir, file);
        const rel = relative(repoRoot, abs).replace(/\\/g, "/");
        tests.push(...extractNodeTests(readFileSync(abs, "utf8"), rel));
      }
    } else if (def.kind === "node_files") {
      for (const rel of def.files) {
        const abs = join(repoRoot, rel);
        tests.push(...extractNodeTests(readFileSync(abs, "utf8"), rel));
      }
    } else if (def.kind === "browser") {
      for (const rel of def.files) {
        const abs = join(repoRoot, rel);
        tests.push(...extractBrowserTests(readFileSync(abs, "utf8"), rel));
      }
    } else if (def.kind === "script") {
      for (const rel of def.files) {
        const abs = join(repoRoot, rel);
        tests.push(...extractScriptSummary(readFileSync(abs, "utf8"), rel, def.description));
      }
    }

    // Deduplicate test_id within a suite just in case.
    const seen = new Set();
    const uniqueTests = [];
    for (const t of tests) {
      let id = t.test_id;
      if (seen.has(id)) {
        id = `${id}#L${t.line_number}`;
      }
      seen.add(id);
      uniqueTests.push({ ...t, test_id: id });
    }

    suites.push({
      suite_name: def.suite_name,
      suite_type: def.suite_type,
      type_label: SUITE_TYPE_LABELS[def.suite_type] || def.suite_type,
      workflow_name: def.workflow_name,
      description: def.description,
      test_count: uniqueTests.length,
      tests: uniqueTests,
    });
  }

  const totalTests = suites.reduce((sum, s) => sum + s.test_count, 0);
  return {
    repository: REPOSITORY,
    ref: DEFAULT_REF,
    suite_types: SUITE_TYPES,
    total_suites: suites.length,
    total_tests: totalTests,
    suites,
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const outPath = process.argv[2] || join(repoRoot, "backend/app/test_suites_catalog.json");
  const catalog = buildCatalog(repoRoot);
  writeFileSync(outPath, JSON.stringify(catalog, null, 2) + "\n", "utf8");
  console.log(`Generated test catalog: ${catalog.total_suites} suites, ${catalog.total_tests} tests -> ${relative(repoRoot, outPath)}`);
}
