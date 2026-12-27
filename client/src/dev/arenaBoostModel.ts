// Pure data rules for the developer Arena Boost page. No React or DOM, so Node tests can load it.
export type BoostPrice = { game: string; boost: string; default_cost: number; cost: number };
export type BoostPriceList = { min: number; max: number; step: number; boosts: BoostPrice[] };

/** Unsaved prices, keyed by "game/boost". */
export type Drafts = Record<string, number>;

export const priceKey = (item: { game: string; boost: string }) => item.game + "/" + item.boost;

export function gameTitle(game: string): string {
  if (game === "basketball") return "Fast Hoops";
  return game.split("_").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

/** The price the slider shows: the unsaved one, or else the live one. */
export const draftCost = (item: BoostPrice, drafts: Drafts) => drafts[priceKey(item)] ?? item.cost;

/** Set one slider. Moving back to the live price leaves nothing to save. */
export function setDraft(drafts: Drafts, item: BoostPrice, cost: number): Drafts {
  const next = { ...drafts };
  if (cost === item.cost) delete next[priceKey(item)];
  else next[priceKey(item)] = cost;
  return next;
}

export function resetAll(drafts: Drafts, items: BoostPrice[]): Drafts {
  return items.reduce((next, item) => setDraft(next, item, item.default_cost), drafts);
}

export function pendingChanges(items: BoostPrice[], drafts: Drafts) {
  return items
    .filter(item => draftCost(item, drafts) !== item.cost)
    .map(item => {
      const cost = draftCost(item, drafts);
      return { game: item.game, boost: item.boost, cost: cost === item.default_cost ? null : cost };
    });
}

export function groupByGame(items: BoostPrice[], only = ""): { game: string; title: string; boosts: BoostPrice[] }[] {
  const games = [...new Set(items.map(item => item.game))].filter(game => !only || game === only);
  return games.map(game => ({ game, title: gameTitle(game), boosts: items.filter(item => item.game === game) }));
}
