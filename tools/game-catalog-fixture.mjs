// Full public stock catalog for intercepted browser requests.
export const gameSlugs = [
  "basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings", "strike-zone",
  "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise",
];

export function gameCatalog(statuses = {}) {
  return { games: gameSlugs.map(slug => ({ slug, status: statuses[slug] ?? "active" })) };
}
