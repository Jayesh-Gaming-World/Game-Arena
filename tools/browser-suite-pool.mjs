// Feedback #254: run independent browser scenarios concurrently with a small,
// bounded number of workers. Each scenario owns its own Playwright browser
// context (and its own mocked wallet/session), so scenarios never share page,
// storage or account state. Concurrency stays conservative because GitHub's
// ubuntu-latest runner has 4 vCPUs and the games render with software WebGL.

export const DEFAULT_BROWSER_CONCURRENCY = 2;
export const MAX_BROWSER_CONCURRENCY = 4;

/**
 * Read BROWSER_SUITE_CONCURRENCY. Empty or unset uses the fallback (default 2).
 * Values are clamped to 1..MAX_BROWSER_CONCURRENCY; anything that is not a
 * positive integer falls back to the default instead of failing the suite.
 */
export function browserConcurrency(env = process.env, fallback = DEFAULT_BROWSER_CONCURRENCY) {
  const raw = env.BROWSER_SUITE_CONCURRENCY;
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isInteger(value) || value < 1) {
    console.warn(`Ignoring invalid BROWSER_SUITE_CONCURRENCY=${JSON.stringify(raw)}; using ${fallback}`);
    return fallback;
  }
  return Math.min(value, MAX_BROWSER_CONCURRENCY);
}

/**
 * Run `worker(item, index)` for every item with at most `concurrency` in
 * flight, starting items in order. Every item runs even if an earlier one
 * fails (no lost coverage). Results keep the input order. If any worker
 * rejects, the first rejection (in input order) is rethrown after all items
 * finish, matching the sequential `for` loop's failing exit status.
 */
export async function runScenarios(items, worker, concurrency = browserConcurrency()) {
  const list = Array.from(items);
  const results = new Array(list.length);
  const errors = new Array(list.length);
  const workers = Math.max(1, Math.min(Math.floor(concurrency) || 1, list.length));
  let next = 0;
  async function lane() {
    while (next < list.length) {
      const index = next++;
      try {
        results[index] = await worker(list[index], index);
      } catch (error) {
        errors[index] = { error };
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, lane));
  const failed = errors.findIndex(entry => entry);
  if (failed !== -1) throw errors[failed].error;
  return results;
}
