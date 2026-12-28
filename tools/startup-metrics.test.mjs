import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");
const source = readFileSync(new URL("../client/src/dev/startupMetrics.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
const exports = {};
runInNewContext(outputText, { exports, URL, Number });
const { readStartupMetrics } = exports;
const origin = "https://arena.invalid";
const timeline = (nav, marks, resources = []) => ({
  getEntriesByType: type => type === "navigation" ? [nav] : type === "resource" ? resources :
    type === "paint" ? [{ name: "first-contentful-paint", startTime: 150 }] : [],
  getEntriesByName: name => Object.hasOwn(marks, name.replace("arena:startup:", "")) ?
    [{ startTime: marks[name.replace("arena:startup:", "")] }] : [],
});
const response = (startTime, responseEnd, duration, url = origin + "/api/games/status") => ({
  name: url, startTime, responseEnd, serverTiming: [{ name: "arena-service-wait", duration }],
});
test("warm reload separates lobby paint from backend gate wait", () => {
  const result = readStartupMetrics(timeline({ type: "reload", transferSize: 1400, responseStart: 95, responseEnd: 120 },
    { "catalog-request": 200, "catalog-settled": 320, "catalog-ready": 320, "lobby-painted": 400,
      "auth-settled": 500, "wallet-settled": 900 }, [
      response(200, 310, 0), response(15000, 15100, 100),
    ]), origin);
  assert.equal(result.navigation, "Reload");
  assert.equal(result.htmlDelivery, "Network transfer");
  assert.equal(result.lobbyPaint, 400);
  assert.equal(result.catalogLatency, 120);
  assert.equal(result.serviceWait, 0);
  assert.equal(result.walletSettled, 900);
});
test("cold gate wait is distinct from network and render, with no identifiers in output", () => {
  const result = readStartupMetrics(timeline({ type: "navigate", transferSize: 0, decodedBodySize: 1000, responseStart: 5 },
    { "catalog-request": 500, "catalog-settled": 6500, "catalog-ready": 6500, "lobby-painted": 6600 },
    [response(100, 6490, 5432.4, origin + "/api/games/status?private=secret")]), origin);
  assert.equal(result.htmlDelivery, "Cache / local response");
  assert.equal(result.catalogLatency, 6400);
  assert.equal(result.serviceWait, 5432);
  assert.equal(result.lobbyPaint, 6600);
  assert.equal(result.authSettled, null);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|arena.invalid/);
});
test("catalog failure never claims readiness, missing timing never becomes zero", () => {
  const result = readStartupMetrics(timeline({ type: "reload" }, { "catalog-request": 100, "catalog-settled": 500 },
    [response(100, 450, 12, "https://other.invalid/api/games/status"), response(900, 1000, 14)]), origin);
  assert.equal(result.catalogLatency, 400);
  assert.equal(result.catalogReady, null);
  assert.equal(result.serviceWait, null);
  assert.equal(result.lobbyPaint, null);
  assert.equal(readStartupMetrics(undefined, origin).navigation, "Unavailable");
});
