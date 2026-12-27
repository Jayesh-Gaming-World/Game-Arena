// Feedback #137: pure data rules of the Developer > Arena Boost page, and live prices in the Boosts bar.
import assert from "node:assert/strict";
import test from "node:test";
import { BOOST_PRICES_AC, boostStatus, createBoostPriceLoader, livePrices } from "../client/src/boosts/catalog.ts";
import {
  draftCost, groupByGame, pendingChanges, resetAll, setDraft,
} from "../client/src/dev/arenaBoostModel.ts";

const retry = { game: "basketball", boost: "retry_shot", default_cost: 35, cost: 60 };
const zoom = { game: "bullseye", boost: "aim_zoom", default_cost: 25, cost: 25 };

test("only moved sliders are saved, and the default is sent as a reset", () => {
  let drafts = setDraft({}, zoom, 40);
  assert.deepEqual(pendingChanges([retry, zoom], drafts), [{ game: "bullseye", boost: "aim_zoom", cost: 40 }]);
  drafts = setDraft(drafts, zoom, 25);
  assert.deepEqual(drafts, {});
  assert.deepEqual(pendingChanges([retry, zoom], setDraft({}, retry, 35)), [{ game: "basketball", boost: "retry_shot", cost: null }]);
});

test("reset all returns every boost to its default", () => {
  const drafts = resetAll(setDraft({}, zoom, 90), [retry, zoom]);
  assert.deepEqual([retry, zoom].map(item => draftCost(item, drafts)), [35, 25]);
});

test("boosts are grouped by game and filterable", () => {
  assert.deepEqual(groupByGame([retry, zoom]).map(group => group.title), ["Fast Hoops", "Bullseye"]);
  assert.deepEqual(groupByGame([retry, zoom], "bullseye").map(group => group.game), ["bullseye"]);
});

test("the Boosts bar uses the live price over the default", () => {
  const prices = livePrices("basketball", { basketball: [{ boost: "retry_shot", cost: 60 }, { boost: "power_boost", cost: -1 }, { boost: "nope", cost: 5 }] });
  assert.deepEqual(prices, { ...BOOST_PRICES_AC, retry_shot: 60 });
  assert.deepEqual(livePrices("basketball", undefined), BOOST_PRICES_AC);
  const status = boostStatus({ boost: "retry_shot", balance: 40, used: 0, ready: true, price: prices.retry_shot });
  assert.deepEqual(status, { disabled: true, note: "Need 20 more AC" });
});

test("a late catalog cannot undo a price correction or cross into a new run", async () => {
  const loader = createBoostPriceLoader();
  const catalog = cost => ({ catalog: { basketball: [{ boost: "power_boost", cost }] } });
  const shown = [];
  const show = prices => shown.push(prices.power_boost);
  const slow = Promise.withResolvers();
  const initial = loader.load("basketball", slow.promise, show);
  await loader.load("basketball", Promise.resolve(catalog(31)), show);
  slow.resolve(catalog(30));
  await initial;
  assert.deepEqual(shown, [31]);

  const pending = loader.load("basketball", Promise.resolve(catalog(32)), show);
  loader.invalidate();
  await pending;
  assert.deepEqual(shown, [31]);
  await loader.load("basketball", Promise.resolve(catalog(33)), show);
  assert.deepEqual(shown, [31, 33]);
});
