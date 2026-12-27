// Feedback #153: pure data rules of the Developer > AC Economy page, and refused boost taps.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BOOST_PRICES_AC, GAME_BOOSTS, boostStatus, isShortOfAc } from "../client/src/boosts/catalog.ts";
import {
  areaPath, BOOST_SIGNALS, bucketNote, CHALLENGE_SIGNALS, changeSummary, chartGeometry, dayLabel, delta, gameName, hourLabel, linePath,
  maybe, median, niceMax, number, percent, playTime, signed, sinkGauge, stackParts, trendInsight, weekdayLabel, windowLabel,
} from "../client/src/dev/acEconomyModel.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("numbers, dates and missing values are written for people", () => {
  assert.equal(number(14820), "14,820");
  assert.deepEqual([signed(6680), signed(-40), signed(0)], ["+6,680", "−40", "0"]);
  assert.equal(maybe(null), "—");
  assert.equal(maybe(0, percent), "0%");
  assert.deepEqual([playTime(0), playTime(20), playTime(1500), playTime(40680)], ["—", "1 min", "25 min", "11.3 h"]);
  assert.equal(dayLabel("2026-12-20"), "Dec 20");
  assert.equal(weekdayLabel("2026-12-20"), "Sun");
  assert.deepEqual([hourLabel("2026-12-26T00:00:00-08:00"), hourLabel("2026-12-26T14:00:00-08:00")], ["12 AM", "2 PM"]);
  assert.equal(gameName("basketball"), "Fast Hoops");
  assert.equal(gameName(null), "Arena-wide");
  assert.deepEqual(windowLabel({ period: "7d", window: { start: "2026-12-20T00:00:00-08:00", end: "2026-12-26T22:00:00-08:00", bucket: "day", days: 7 } }),
    { range: "Last 7 days · Dec 20 – Dec 26", compared: "Compared with prior 7 days" });
  assert.equal(delta(null), null);
  assert.deepEqual(delta(-5), { text: "▼ −5%", tone: "coral" });
});

test("the sink ratio is judged against the 60 to 85% band", () => {
  const verdicts = [null, 0.1, 0.55, 0.6, 0.85, 0.95, 1.4].map(ratio => sinkGauge(ratio).verdict);
  assert.deepEqual(verdicts, ["Nothing minted yet", "Inflationary", "Slightly inflationary", "Healthy loop", "Healthy loop", "Running low", "Players running dry"]);
  assert.equal(sinkGauge(1.4).fill, 100);
  assert.equal(sinkGauge(0.55).label, "55% Sink Ratio");
});

test("every server signal has a label and a rule", () => {
  const server = read("backend/app/ac_economy.py");
  for (const [name, table] of [["boost_signal", BOOST_SIGNALS], ["challenge_signal", CHALLENGE_SIGNALS]]) {
    const body = server.slice(server.indexOf("def " + name), server.indexOf("\n\n\n", server.indexOf("def " + name)));
    const returned = new Set([...body.matchAll(/return "(\w+)"/g)].map(match => match[1]));
    assert.deepEqual([...returned].sort(), Object.keys(table).sort(), name);
    for (const { label, rule } of Object.values(table)) assert(label && rule);
  }
});

test("chart geometry keeps the data inside its axes", () => {
  assert.deepEqual([niceMax(0), niceMax(3), niceMax(2220), niceMax(10000)], [100, 4, 4000, 10000]);
  const points = Array.from({ length: 30 }, (_, i) => ({ date: "d" + i, minted: i * 10, spent: i }));
  const chart = chartGeometry(points, 320, 200);
  assert.equal(chart.xs.length, 30);
  assert(chart.xs.every(x => x > chart.left && x < chart.right));
  assert([...chart.minted, ...chart.spent].every(y => y >= chart.top && y <= chart.bottom));
  assert(chart.labels.includes(29) && chart.labels.length <= 6, "labels " + chart.labels);
  assert.equal(chart.values, false);
  assert.equal(chartGeometry(points.slice(0, 7), 900, 270).values, true);
  assert.equal(chartGeometry(points.slice(0, 1), 300, 200).xs[0], (44 + 278) / 2);
  assert.equal(linePath([0, 10], [5, 1]), "M0.0 5.0 L10.0 1.0");
  assert.equal(areaPath([0], [5], 9), "");
  assert(areaPath([0, 10], [5, 1], 9).endsWith("L10.0 9 L0.0 9 Z"));
});

test("price changes are summarised and their effect on spending described", () => {
  const change = { changed_at: "2026-12-23T09:00:00-08:00", date: "2026-12-23", changes: [
    { game: "turbo_rush", boost: "extra_life", label: "Extra Life", old_cost: 40, new_cost: 45 },
    { game: "bullseye", boost: "aim_zoom", label: "Aim Zoom", old_cost: 25, new_cost: 30 },
  ] };
  assert.equal(changeSummary(change), "Turbo Rush Extra Life 40 → 45 AC, +1 more");
  const points = [21, 22, 23, 24, 25, 26].map((day, i) => ({ date: "2026-12-" + day, minted: 200, spent: [100, 100, 130, 150, 150, 10][i] }));
  assert.equal(trendInsight(points, [change], "day"),
    "Average AC spent per day went from 100 to 150 (+50%) after the Dec 23 price change, while minted went from 200 to 200.");
  assert.equal(trendInsight(points, [], "day"), null);
  assert.equal(trendInsight(points, [{ ...change, date: "2026-12-26" }], "day"), null);
});

test("wallet buckets and stacked bars add up", () => {
  const bucket = { bucket: "50-199", min: 50, max: 199, players: 3, pct_players: 34, ac_held: 300, pct_ac_held: 18 };
  assert.equal(bucketNote(bucket, 1, 185).text, "Median 185 AC sits here");
  assert.equal(bucketNote(bucket, 1, 20).text, "Saving for a boost");
  assert.equal(bucketNote({ ...bucket, players: 0 }, 1, 20), null);
  assert.equal(bucketNote({ ...bucket, min: 500, max: null, pct_ac_held: 45 }, 3, 20).text, "High hoard");
  assert.deepEqual(stackParts([1, 0, 3]), [{ index: 0, width: 25 }, { index: 2, width: 75 }]);
  assert.deepEqual(stackParts([0, 0]), []);
  assert.deepEqual([median([]), median([3, 1, 2]), median([4, 1, 2, 3])], [null, 2, 2.5]);
});

test("only a purchase that AC alone stops counts as a refused tap", () => {
  // Prices are explicit so the case holds whatever the default price is.
  const short = { boost: "extra_life", balance: 10, used: 0, price: 40 };
  assert.equal(isShortOfAc(short), true);
  assert.equal(boostStatus({ ...short, ready: true }).note, "Need 30 more AC");
  for (const other of [{ balance: 40 }, { used: 1 }, { active: 2 }, { pending: true }, { locked: true }, { price: 10 }]) {
    assert.equal(isShortOfAc({ ...short, ...other }), false, JSON.stringify(other));
  }
});

test("the server names every boost the way the chips do", () => {
  for (const [game, boosts] of Object.entries(GAME_BOOSTS)) {
    for (const boost of Object.keys(boosts)) assert(boost in BOOST_PRICES_AC, game);
  }
  const bar = read("client/src/boosts/BoostBar.tsx");
  assert(bar.includes("boosts.lowAcTap(id)"));
  assert(read("client/src/dev/DeveloperTools.tsx").includes('label: "AC Economy"'));
});
