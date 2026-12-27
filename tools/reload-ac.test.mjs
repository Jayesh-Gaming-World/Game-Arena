// Developer > Reload AC: pure data rules, and the gating that keeps grants to whitelisted emails.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  applyReload, formatAc, HISTORY_SHOWN, parseAmount, prependReload, providerNames,
} from "../client/src/dev/reloadAcModel.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("only whole amounts from 1 to 10,000 are accepted", () => {
  assert.equal(parseAmount("1"), 1);
  assert.equal(parseAmount(" 500 "), 500);
  assert.equal(parseAmount("10000"), 10_000);
  for (const text of ["", "0", "-10", "10001", "1.5", "1e3", "1,000", "abc", "999999"]) {
    assert.equal(parseAmount(text), null, JSON.stringify(text));
  }
});

test("a grant updates only that player's balance", () => {
  const users = [{ user_id: 1, balance: 5 }, { user_id: 2, balance: 9 }];
  assert.deepEqual(applyReload(users, { target_user_id: 2, balance: 509 }), [{ user_id: 1, balance: 5 }, { user_id: 2, balance: 509 }]);
});

test("the newest grant comes first and the list stays bounded", () => {
  const old = Array.from({ length: HISTORY_SHOWN }, (_, index) => ({ id: index + 1 }));
  const next = prependReload(old, { id: 99 });
  assert.equal(next.length, HISTORY_SHOWN);
  assert.equal(next[0].id, 99);
  assert.equal(prependReload(next, { id: 99 }).filter(entry => entry.id === 99).length, 1);
});

test("amounts and providers read naturally", () => {
  assert.equal(formatAc(10_000), "10,000");
  assert.equal(providerNames(["facebook", "google"]), "Facebook, Google");
});

test("the menu entry and every grant control stay disabled without the whitelist", () => {
  const menu = read("client/src/dev/DeveloperTools.tsx");
  assert.match(menu, /const locked = id === "reload" && !canReloadAc;/);
  assert.match(menu, /disabled=\{locked\}/);
  assert.match(menu, /Whitelisted email only/);
  assert.match(read("client/App.tsx"), /canReloadAc=\{Boolean\(profile\?\.can_reload_ac\)\}/);
  const page = read("client/src/dev/ReloadAcPage.web.tsx");
  assert.match(page, /const allowed = canReload && !refused;/);
  assert.match(page, /type="submit" className="devfb-btn devfb-primary" disabled=\{!allowed \|\| busy \|\| amount === null\}/);
});
