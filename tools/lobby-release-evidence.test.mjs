import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { documentEvidence, responseEvidence, observeReleaseResponses } from "./lobby-release-evidence.mjs";

const entry = name => "/_expo/static/js/web/index-" + name + ".js";
const html = (build, name) => '<meta name="arena-build" content="' + build + '" /><template id="arena-entry"><script src="' + entry(name) + '" defer></script></template>';

test("extracts public build marker and required entry, not arbitrary HTML", () => {
  assert.deepEqual(documentEvidence(html("old%3Abuild", "old") + '<p>private</p>'), {buildId:"old%3Abuild", entries:[entry("old")]});
  assert.deepEqual(documentEvidence("<p>no build</p>"), {buildId:null, entries:[]});
});

test("response evidence excludes all query values, cookies and auth", () => {
  assert.deepEqual(responseEvidence("https://arena.test" + entry("old") + "?__arena_retry=private&token=secret#fragment", 404,
    {"cache-control":"no-store", age:"1", "x-vercel-cache":"MISS", "x-vercel-id":"region::request", "set-cookie":"secret", authorization:"secret", location:"private"}), {
      path:entry("old"), retry:true, status:404,
      headers:{"cache-control":"no-store", age:"1", "x-vercel-cache":"MISS", "x-vercel-id":"region::request"},
    });
});

test("observes original and retry documents plus failed asset without changing outcomes", async () => {
  const page = new EventEmitter(); const frame = {}; page.mainFrame = () => frame;
  const records = [];
  const finish = observeReleaseResponses(page, "https://arena.test/", (kind, info) => records.push({kind, ...info}));
  const emit = (path, status, body, document = false, origin = "https://arena.test") => page.emit("response", {
    url: () => origin + path, status: () => status, headers: () => ({"cache-control":"no-store"}), ok: () => status === 200,
    request: () => ({isNavigationRequest: () => document, frame: () => frame}),
    text: async () => {if (body instanceof Error) throw body; return body;},
  });
  emit("/", 200, html("old", "old"), true);
  emit(entry("old"), 404, "missing");
  emit("/?__arena_retry=private", 200, html("new", "new"), true);
  emit(entry("new") + "?__arena_retry=private", 200, "script");
  emit("/", 200, new Error("private response unavailable"), true);
  emit("/", 200, html("external", "external"), true, "https://other.test");
  await finish();
  assert.deepEqual(records.filter(r => r.kind === "Release document").map(r => [r.retry, r.buildId, r.entries, r.bodyUnavailable]), [
    [false,"old",[entry("old")],undefined], [true,"new",[entry("new")],undefined], [false,undefined,undefined,true],
  ]);
  assert(records.some(r => r.status === 404 && r.path === entry("old")));
  assert(!JSON.stringify(records).includes("private"));
  assert(!JSON.stringify(records).includes("external"));
  assert.equal(page.listenerCount("response"), 0);
});
