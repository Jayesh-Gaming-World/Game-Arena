// Wait for the production alias to serve the same build as /api/version.
// This only delays the strict browser smoke test; it never discards browser errors.
import { setTimeout as delay } from "node:timers/promises";
import { documentEvidence } from "./lobby-release-evidence.mjs";

export const PRODUCTION_HTML_TIMEOUT_MS = 2 * 60_000;

export async function waitForProductionHtml(url, buildId, {
  request = fetch,
  wait = delay,
  now = Date.now,
  timeoutMs = PRODUCTION_HTML_TIMEOUT_MS,
  intervalMs = 2000,
  log = console.log,
  warn = console.warn,
} = {}) {
  const deadline = now() + timeoutMs;
  const expected = encodeURIComponent(buildId);
  const origin = new URL(url).origin;
  let consecutive = 0;
  let previous = "";

  async function get(target) {
    const remaining = deadline - now();
    if (remaining <= 0) throw Error("Readiness deadline reached");
    return request(target, {
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(1, Math.min(10000, Math.ceil(remaining)))),
    });
  }

  async function check() {
    const response = await get(url);
    if (response.status !== 200) {
      await response.body?.cancel();
      return "HTML returned HTTP " + response.status;
    }
    const html = await response.text();
    const doc = documentEvidence(html);
    if (doc.buildId !== expected) return "HTML build is " + (doc.buildId ?? "missing") + "; expected " + expected;
    if (!doc.entries.length) return "HTML has no entry scripts";

    const styles = [...html.matchAll(/<link rel="stylesheet" href="(\/(?:_expo|assets)\/[^"]+)"\s*\/?>/g)]
      .map(([, path]) => path.replaceAll("&amp;", "&"));
    const assets = [...new Set([...doc.entries, ...styles])].map(path => new URL(path, url));
    const results = await Promise.all(assets.map(async asset => {
      try {
        if (asset.origin !== origin) return "Unexpected asset origin for " + asset.pathname;
        const result = await request(asset, {
          method: "HEAD",
          cache: "no-store",
          redirect: "manual",
          signal: AbortSignal.timeout(Math.max(1, Math.min(10000, Math.ceil(deadline - now())))),
        });
        await result.body?.cancel();
        if (result.status !== 200) return asset.pathname + " returned HTTP " + result.status;
        const type = (result.headers.get("content-type") ?? "").toLowerCase();
        if (type.includes("text/html")) return asset.pathname + " returned HTML instead of an asset";
        return null;
      } catch (error) {
        return asset.pathname + ": " + error.message;
      }
    }));
    return results.find(Boolean) ?? null;
  }

  while (now() < deadline) {
    let problem;
    try {
      problem = await check();
    } catch (error) {
      problem = error.message;
    }
    if (!problem) {
      consecutive++;
      // A second read reduces the chance of the browser catching a late stale response.
      if (consecutive >= 2 && now() <= deadline) {
        log("Production HTML and bundle assets are ready", {buildId: expected});
        return true;
      }
    } else {
      consecutive = 0;
      if (problem !== previous) log("Waiting for production HTML: " + problem);
    }
    previous = problem ?? "";
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await wait(Math.min(intervalMs, remaining));
  }
  // Run the unchanged browser checks so a genuinely broken build can still
  // produce the three confirmed startup failures required for rollback.
  warn("Production HTML readiness timed out; running the strict browser smoke test");
  return false;
}
