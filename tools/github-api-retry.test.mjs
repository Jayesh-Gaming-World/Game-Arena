// Feedback #305: GitHub API rate limits must not fail CI jobs as author failures.
import test from "node:test";
import assert from "node:assert/strict";
import { fetchWithRetry, getPages, isRateLimited, retryDelayMs, RateLimitError, INFRA_MESSAGE } from "./github-api-retry.mjs";

const response = (status, body = "", headers = {}) => new Response(body, { status, headers });

function clock() {
  let t = 0;
  const waits = [];
  return { waits, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } };
}

test("403 rate limit is retried and then succeeds", async () => {
  const c = clock();
  const replies = [response(403, '{"message":"API rate limit exceeded for installation"}'), response(200, "[]")];
  let calls = 0;
  const res = await fetchWithRetry("https://api.github.com/x", {}, { fetchImpl: async () => replies[calls++], sleep: c.sleep, now: c.now, log() {}, random: () => 0 });
  assert.equal(res.status, 200);
  assert.equal(calls, 2);
  assert.equal(c.waits.length, 1);
});

test("429 with Retry-After waits the requested time", async () => {
  const c = clock();
  const replies = [response(429, "slow down", { "retry-after": "7" }), response(200, "[]")];
  let calls = 0;
  const res = await fetchWithRetry("https://api.github.com/x", {}, { fetchImpl: async () => replies[calls++], sleep: c.sleep, now: c.now, log() {} });
  assert.equal(res.status, 200);
  assert.deepEqual(c.waits, [7000]);
});

test("a non-rate-limit 403 fails fast without retrying", async () => {
  const c = clock();
  let calls = 0;
  const res = await fetchWithRetry("https://api.github.com/x", {}, { fetchImpl: async () => { calls++; return response(403, '{"message":"Resource not accessible by integration"}'); }, sleep: c.sleep, now: c.now, log() {} });
  assert.equal(res.status, 403);
  assert.equal(calls, 1);
  assert.deepEqual(c.waits, []);
});

test("x-ratelimit-reset is used when the primary limit is exhausted", () => {
  const headers = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1030" });
  assert.equal(retryDelayMs({ headers, attempt: 0, now: 1000 * 1000 }), 31000);
  assert.equal(isRateLimited(403, headers, ""), true);
  assert.equal(isRateLimited(403, new Headers(), "forbidden"), false);
});

test("after the retry budget the error says infra: GitHub API rate limit", async () => {
  const c = clock();
  await assert.rejects(
    fetchWithRetry("https://api.github.com/x", {}, { fetchImpl: async () => response(403, "API rate limit exceeded", { "retry-after": "60" }), sleep: c.sleep, now: c.now, log() {}, budgetMs: 150000 }),
    (err) => err instanceof RateLimitError && err.message.startsWith(INFRA_MESSAGE),
  );
});

test("getPages follows Link next and returns one entry per page", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith("page=2")) return response(200, '[{"filename":"b"}]');
    return response(200, '[{"filename":"a"}]', { link: '<https://api.github.com/repos/o/r/pulls/1/files?per_page=100&page=2>; rel="next"' });
  };
  const pages = await getPages("repos/o/r/pulls/1/files?per_page=100", { token: "t" }, { fetchImpl });
  assert.deepEqual(pages, [[{ filename: "a" }], [{ filename: "b" }]]);
  assert.equal(urls.length, 2);
});
