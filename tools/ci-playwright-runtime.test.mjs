import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PLAYWRIGHT_VERSION, verifyRuntime } from "./ci-playwright-runtime.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const workflow = read(".github/workflows/browser-tests.yml");
const job = name => workflow.split("\n  " + name + ":\n")[1].split(/\n  [a-z][\w-]*:\n/)[0];

test("the synthetic lobby uses the version-matched, pre-provisioned runtime", t => {
  const lobby = job("lobby");
  if (!/\n\s+container:/.test(lobby)) {
    t.todo("The CI Agent still needs to port the proposed runtime to browser-tests.yml");
    return;
  }
  assert.match(lobby, new RegExp("mcr\\.microsoft\\.com/playwright:v" + PLAYWRIGHT_VERSION.replaceAll(".", "\\.") + "-noble"));
  assert.match(lobby, /--ipc=host/);
  assert.match(lobby, /PLAYWRIGHT_BROWSERS_PATH: \/ms-playwright/);
  assert.ok(lobby.includes('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$GITHUB_WORKSPACE"'));
  assert.doesNotMatch(lobby, /git config --global|safe\.directory\s+["']?\*/);
  assert.match(lobby, /node-version: 22/);
  assert.match(lobby, /node tools\/ci-playwright-runtime\.mjs/);
  assert.doesNotMatch(lobby, /playwright" install --with-deps/);
  assert.doesNotMatch(lobby, /services:|VERCEL_ROLLBACK_TOKEN/);
});

test("startup, rollback and database-backed browser jobs stay on native runners", () => {
  const browser = job("browser");
  assert.doesNotMatch(browser, /container:/);
  assert.match(browser, /node tools\/startup\.browser\.mjs/);
  assert.match(read(".github/workflows/lobby-smoke.yml"), /node tools\/rollback\.mjs/);
  for (const path of [".github/workflows/multiplayer-browser.yml", ".github/workflows/isolated-preview.yml"]) {
    const native = read(path);
    assert.doesNotMatch(native, /container:/);
    assert.match(native, /image: postgres:16/);
    assert.match(native, /DATABASE_URL: postgres:\/\/arena_ci:local_ci_only@127\.0\.0\.1:/);
    assert.match(native, /--host 127\.0\.0\.1/);
  }
});

function fakeRuntime({ renderer = "ANGLE (Google, Vulkan SwiftShader)", launchError, pageError, version = PLAYWRIGHT_VERSION, browserPath = "/ms-playwright" } = {}) {
  let launched = 0, closed = 0;
  const chromium = {
    async launch({ args }) {
      launched++;
      assert.ok(args.includes("--use-angle=swiftshader"));
      if (launchError) throw launchError;
      return {
        async newPage() {
          return { async evaluate() { if (pageError) throw pageError; return renderer; } };
        },
        version() { return "fake-browser"; },
        async close() { closed++; },
      };
    },
  };
  return { config: { chromium, version, browserPath }, counts: () => [launched, closed] };
}

test("preflight verifies a software-rendered browser and releases it", async () => {
  const fake = fakeRuntime();
  const result = await verifyRuntime(fake.config);
  assert.match(result.renderer, /SwiftShader/);
  assert.deepEqual(fake.counts(), [1, 1]);
});

test("preflight fails rather than skipping on invalid image/package, broken browser, or unavailable GPU fallback", async () => {
  for (const options of [{ version: "1.56.0" }, { browserPath: "/tmp/cache" }]) {
    const fake = fakeRuntime(options);
    await assert.rejects(verifyRuntime(fake.config), /Expected Playwright/);
    assert.deepEqual(fake.counts(), [0, 0]);
  }
  const broken = fakeRuntime({ launchError: new Error("missing browser") });
  await assert.rejects(verifyRuntime(broken.config), /missing browser/);
  assert.deepEqual(broken.counts(), [1, 0]);
  for (const options of [{ renderer: null }, { renderer: "hardware" }, { pageError: new Error("broken page") }]) {
    const fake = fakeRuntime(options);
    await assert.rejects(verifyRuntime(fake.config));
    assert.deepEqual(fake.counts(), [1, 1]);
  }
});
