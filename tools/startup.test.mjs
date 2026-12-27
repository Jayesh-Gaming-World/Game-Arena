import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { installStartup } from "./startup.mjs";

const paths = ["runtime", "index"].map(name => "/_expo/static/js/web/" + name + ".js");
const tags = paths.map(path => '<script src="' + path + '" defer></script>').join("");
const html = installStartup('<body><div id="root"></div>' + tags + '</body>');

function run(href = "https://example.org/?lang=en#play") {
  const events = {}, reports = [];
  const scripts = [], navigations = [], button = {}, panel = {
    hidden: true, remove() { this.removed = true; }, querySelector: () => button,
  };
  let timer, notify, rendered = false, cleaned;
  const elements = {
    root: { querySelector: () => rendered },
    "arena-entry": { content: { querySelectorAll: () => paths.map(path => ({getAttribute: () => path})) } },
    "arena-recovery": panel, "arena-startup-id": {},
  };
  vm.runInNewContext(html.split("<script>")[1].split("</script>")[0], {
    window: {addEventListener(name, cb) { events[name] = cb; }},
    fetch: async (path, options) => { reports.push({path, options}); },
    URL, location: {href, replace: next => navigations.push(next)},
    history: {replaceState: (_, __, next) => { cleaned = next; }},
    document: {querySelector: () => ({content: "build1"}), getElementById: id => elements[id], createElement: () => ({}),
      body: {appendChild: script => scripts.push(script)}},
    MutationObserver: class {
      constructor(fn) { notify = fn; }
      observe() {}
      disconnect() { notify = undefined; }
    },
    setTimeout(fn, ms) { assert.equal(ms, 8000); timer = fn; return 1; },
    clearTimeout() { timer = undefined; },
  });
  return { events, reports, scripts, navigations, panel, button, expire: () => timer?.(),
    mount() { rendered = true; notify?.(); return cleaned; } };
}

test("normal startup preserves Metro order and disarms the timeout", () => {
  assert.ok(html.includes('<template id="arena-entry">' + tags + '</template>'));
  const page = run();
  assert.deepEqual(page.scripts.map(s => new URL(s.src).pathname), paths);
  assert.ok(page.scripts.every(s => s.async === false && s.fetchPriority === "high" && !s.src.includes("?")));
  page.mount();
  page.expire();
  assert.equal(page.navigations.length, 0);
});

test("one automatic retry refreshes both scripts and preserves the URL", () => {
  const first = run();
  first.expire();
  assert.equal(first.navigations.length, 1);
  const retry = run(first.navigations[0]);
  assert.ok(retry.scripts.every(s => new URL(s.src).searchParams.has("__arena_retry")));
  assert.equal(retry.mount(), "https://example.org/?lang=en#play");
  retry.expire();
  assert.equal(retry.navigations.length, 0);
});

test("persistent failure waits for manual retry, late success clears the panel", () => {
  const retry = run("https://example.org/?__arena_retry=1");
  retry.expire();
  assert.equal(retry.panel.hidden, false);
  assert.equal(retry.navigations.length, 0);
  retry.button.onclick();
  assert.equal(retry.navigations.length, 1);
  assert.ok(new URL(retry.navigations[0]).searchParams.has("__arena_retry"));
  retry.mount();
  assert.ok(retry.panel.removed);
});

test("unexpected export format fails the build", () => {
  assert.throws(() => installStartup("<body></body>"), /Unexpected Expo/);
});

test("telemetry deduplicates events and excludes private details", () => {
  const page = run("https://example.org/?code=secret");
  const event = {target: {tagName: "SCRIPT", src: "private"}, message: "private"};
  page.events.error(event);
  page.events.error(event);
  page.mount();
  page.events.unhandledrejection({reason: "private"});
  assert.deepEqual(page.reports.map(({options}) => JSON.parse(options.body)), [
    {kind: "script_load", build: "build1", retry: false, phase: "startup"},
    {kind: "rejection", build: "build1", retry: false, phase: "runtime"},
  ]);
  for (const {path, options} of page.reports) {
    assert.equal(path, "/api/client-error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
  }
});

test("a failed entry retries immediately, once, without reporting a timeout", () => {
  const page = run();
  for (const script of page.scripts) {
    page.events.error({target: {tagName: "SCRIPT"}});
    script.onerror?.();
  }
  assert.equal(page.navigations.length, 1);
  page.expire();
  assert.equal(page.navigations.length, 1);
  assert.deepEqual(page.reports.map(r => JSON.parse(r.options.body).kind), ["script_load"]);
  const retry = run(page.navigations[0]);
  retry.scripts[0].onerror?.();
  assert.equal(retry.navigations.length, 0);
  assert.equal(retry.panel.hidden, false);
  retry.expire();
  assert.equal(retry.reports.length, 0);
  assert.equal(retry.mount(), "https://example.org/?lang=en#play");
  assert.ok(retry.panel.removed);
});

test("unrelated scripts, late errors and concurrent timeouts cannot restart the app", () => {
  const page = run();
  page.events.error({target: {tagName: "SCRIPT"}});
  assert.equal(page.navigations.length, 0);
  page.mount();
  page.scripts[1].onerror?.();
  assert.equal(page.navigations.length, 0);
  const stalled = run();
  stalled.expire();
  stalled.scripts[0].onerror?.();
  assert.equal(stalled.navigations.length, 1);
});
