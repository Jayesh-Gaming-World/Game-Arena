export type GameStatus = "active" | "archived" | "suspended";
export type GameAvailability = Readonly<Record<string, GameStatus | undefined>>;

export function isGameStatus(value: unknown): value is GameStatus {
  return value === "active" || value === "archived" || value === "suspended";
}

/** A partial catalog could wrongly make a suspended title playable. */
export function parseGameAvailability(value: unknown, slugs: readonly string[]): GameAvailability {
  const games = (value as { games?: unknown } | null)?.games;
  if (!Array.isArray(games)) throw new Error("Game availability is unavailable.");

  const statuses: Record<string, GameStatus> = Object.create(null);
  for (const game of games) {
    if (!game || !slugs.includes(game.slug)) continue;
    if (!isGameStatus(game.status) || statuses[game.slug]) {
      throw new Error("Game availability is unavailable.");
    }
    statuses[game.slug] = game.status;
  }

  if (!slugs.every(slug => statuses[slug])) throw new Error("Game availability is unavailable.");
  return statuses;
}

export function isPlayableGame(status: GameStatus | undefined): boolean {
  return status === "active" || status === "archived";
}

export function gameLinkFromUrl(value: string): string | null {
  try {
    return new URL(value).searchParams.get("game");
  } catch {
    return null;
  }
}
