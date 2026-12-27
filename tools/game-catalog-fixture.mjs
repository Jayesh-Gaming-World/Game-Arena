import { gameSlugs } from "./lobby-catalog.mjs";

export { gameSlugs };

// Full public stock catalog for intercepted browser requests.
export function gameCatalog(statuses = {}) {
  return { games: gameSlugs.map(slug => ({ slug, status: statuses[slug] ?? "active" })) };
}
