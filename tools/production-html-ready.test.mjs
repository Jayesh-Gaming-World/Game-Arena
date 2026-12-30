import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { waitForProductionHtml, PRODUCTION_HTML_TIMEOUT_MS } from "./production-html-ready.mjs";

const site = "https://arena.test/";
const build = "2026-12-29T03:40:20.043Z";
const js = name => "/_expo/static/js/web/index-" + name + ".js";
const css = "/_expo/static/css/lobby.css";
function document(id = build, name = "new") {
  return '<meta name="arena-build" content="' + encodeURIComponent(id) + '" />' +
    '<link rel="stylesheet" href="' + css + '">' +
    '<template id="arena-entry"><script src="' + js(name) + '" defer></script></template>';
}

function fixture(pages, asset = () => new Response(null, {status:200, headers:{"content-type":"text/javascript"}})) {
  let time = 0, index = 0;
  const calls = [], warnings = [];
  const options = {
    now: () => time,
    wait: async ms => { time += ms; },
    log: () => {},
    warn: message => warnings.push(message),
    request: async (target, init) => {
      const url = new URL(target);
      calls.push({path:url.pathname, method:init.method ?? "GET"});
      assert.equal(url.origin, new URL(site).origin);
      assert.equal(init.cache, "no-store");
      assert.ok(init.signal);
      if (url.pathname === "/") {
        const page = pages[Math.min(index++, pages.length - 1)];
        if (page instanceof Error) throw page;
        return page();
      }
      return asset(url.pathname, index);
    },
  };
  return {options, calls, warnings, time:() => time, pages:() => index};
}
const page = (id = build, name = "new") => () => new Response(document(id, name), {status:200});

test("waits through stale production HTML and missing old bundles", async () => {
  const f = fixture([page("old", "old"), page("old", "old"), page()],
    path => new Response(null, {status:path === js("old") ? 404 : 200}));
  assert.equal(await waitForProductionHtml(site, build, f.options), true);
  assert.equal(f.pages(), 4, "Requires two consecutive ready documents");
  assert.equal(f.time(), 6000);
  assert.deepEqual(f.calls.filter(c => c.method === "HEAD").map(c => c.path),
    [js("new"), css, js("new"), css]);
  assert.deepEqual(f.warnings, []);
});

test("waits until the new build's scripts and stylesheets are available", async () => {
  const f = fixture([page()], (path, index) => {
    if (index === 1 && path === js("new")) return new Response(null, {status:404});
    if (index === 2 && path === css) return new Response(null, {status:503});
    if (index === 3 && path === js("new")) return new Response(null, {status:200, headers:{"content-type":"text/html"}});
    return new Response(null, {status:200});
  });
  assert.equal(await waitForProductionHtml(site, build, f.options), true);
  assert.equal(f.pages(), 5);
  assert.deepEqual(f.warnings, []);
});

test("resets consecutive readiness after an intermittent stale, failed or unavailable document", async () => {
  const f = fixture([
    page(),
    page("old", "old"),
    page(),
    () => new Response(null, {status:503}),
    new Error("network unavailable"),
    () => new Response("<html>no build marker</html>"),
    () => new Response('<meta name="arena-build" content="' + encodeURIComponent(build) + '" />'),
    page(),
    page(),
  ]);
  assert.equal(await waitForProductionHtml(site, build, f.options), true);
  assert.equal(f.pages(), 9);
});

for (const [name, pages, asset] of [
  ["stale HTML", [page("old", "old")], undefined],
  ["missing new bundles", [page()], () => new Response(null, {status:404})],
  ["unavailable HTML", [new Error("fetch failed")], undefined],
  ["redirected HTML", [() => new Response(null, {status:302, headers:{location:"https://other.test/"}})], undefined],
]) {
  test("bounds waiting for " + name + " and hands off to the strict browser test", async () => {
    const f = fixture(pages, asset);
    assert.equal(PRODUCTION_HTML_TIMEOUT_MS, 120000);
    assert.equal(await waitForProductionHtml(site, build, f.options), false);
    assert.equal(f.time(), PRODUCTION_HTML_TIMEOUT_MS);
    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], /running the strict browser smoke test/);
  });
}

test("enables the readiness wait only for the main production-alias step", () => {
  const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const workflow = read(".github/workflows/browser-tests.yml");
  const start = workflow.indexOf("      - name: Check the deployed production alias");
  const end = workflow.indexOf("      - name: Notify grok-bot of CI failure", start);
  assert.ok(start >= 0 && end > start);
  const step = workflow.slice(start, end);
  // Feedback #371: runs only when the tested revision is main itself.
  assert.match(step, /if: needs\.resolve-ref\.outputs\.is_main == 'true'/);
  assert.ok(step.includes('node tools/lobby-smoke.mjs "$SITE" "$GITHUB_SHA" --wait-for-production-html'));
  assert.equal(workflow.split("--wait-for-production-html").length - 1, 1);
  const lobby = read(".github/workflows/lobby-smoke.yml");
  const productionStart = lobby.indexOf("      - name: Check the deployed production alias");
  const productionEnd = lobby.indexOf("      - name: Restore verified previous deployment after three startup failures", productionStart);
  assert.ok(productionStart >= 0 && productionEnd > productionStart);
  assert.ok(lobby.slice(productionStart, productionEnd).includes('node tools/lobby-smoke.mjs "$SITE" "$GITHUB_SHA" --wait-for-production-html'));
  assert.equal(lobby.split("--wait-for-production-html").length - 1, 1);
  assert.ok(read("tools/rollback.mjs").includes('["tools/lobby-smoke.mjs", "https://" + host + "/", revision]'));
  const smoke = read("tools/lobby-smoke.mjs");
  assert.match(smoke, /if \(process\.argv\[4\] === "--wait-for-production-html"\) \{\s*await waitForProductionHtml\(url, buildId\);/);
  assert.ok(smoke.indexOf("await waitForProductionHtml(url, buildId)") < smoke.indexOf("for (let attempt = 1; attempt <= 3; attempt++)"));
});
