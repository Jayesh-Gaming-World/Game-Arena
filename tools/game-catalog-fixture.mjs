import { gameSlugs, unreleasedSlugs } from "./lobby-catalog.mjs";

export { gameSlugs, unreleasedSlugs };

// Full public stock catalog for intercepted browser requests.
export function gameCatalog(statuses = {}) {
  return { games: [
    ...gameSlugs.map(slug => ({ slug, status: statuses[slug] ?? "active" })),
    ...unreleasedSlugs.map(slug => ({ slug, status: statuses[slug] ?? "archived" })),
  ] };
}
