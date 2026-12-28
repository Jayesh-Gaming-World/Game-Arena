import assert from "node:assert/strict";

export const gameSlugs = [
  "basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings", "strike-zone",
  "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise",
];

// Titles that ship archived: older releases do not list them, so checks accept either catalog.
export const unreleasedSlugs = ["hyper-puck-v2", "sunken-signal", "ember-circuit", "skybound-courier", "echoes-archive"];

const statuses = new Set(["active", "archived", "suspended"]);

export async function readLobbyCatalog(response) {
  if (response.status === 404) {
    // Older verified rollback candidates have no catalog endpoint and list every game.
    return { source: "legacy HTTP 404", activeSlugs: gameSlugs };
  }
  assert.ok(response.ok, `Game catalog returned HTTP ${response.status}`);
  const data = await response.json();
  assert.ok(Array.isArray(data?.games), "Expected a complete game catalog");

  const bySlug = new Map();
  for (const game of data.games) {
    assert.ok(gameSlugs.includes(game?.slug) || unreleasedSlugs.includes(game?.slug), "Unexpected game in the catalog");
    assert.ok(statuses.has(game.status), `Invalid status for ${game.slug}`);
    assert.ok(!bySlug.has(game.slug), `Duplicate game ${game.slug}`);
    bySlug.set(game.slug, game.status);
  }
  assert.ok(gameSlugs.every(slug => bySlug.has(slug)), "Expected a complete game catalog");
  return { source: "catalog API", activeSlugs: [...gameSlugs, ...unreleasedSlugs].filter(slug => bySlug.get(slug) === "active") };
}
