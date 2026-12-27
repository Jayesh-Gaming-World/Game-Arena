import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { GameStatus } from "../gameAvailability";
import { isGameStatus } from "../gameAvailabilityModel";

export type GameStatusEntry = { slug: string; status: GameStatus };
export type GameStatsPeriod = "24h" | "7d" | "30d" | "all";
export type GameStats = {
  slug: string;
  active_players: number | null;
  play_seconds: number | null;
  unique_players: number | null;
  longest_session_seconds: number | null;
  median_session_seconds: number | null;
  sessions: number | null;
  returning_players: number | null;
  ac_earned: number | null;
  ac_spent: number | null;
};
export type GameStatsResponse = { period: GameStatsPeriod; tracked_since: string | null; games: GameStats[] };

export async function listGameStatuses(apiBase: string): Promise<{ games: GameStatusEntry[] }> {
  const data = await apiRequest<{ games: GameStatusEntry[] }>(apiBase, "/api/games/status", { cache: "no-store" });
  if (!Array.isArray(data?.games) || data.games.some(game => typeof game?.slug !== "string" || !isGameStatus(game.status))) {
    throw new Error("Invalid game statuses");
  }
  return data;
}

export async function listGameStats(apiBase: string, token: string, period: GameStatsPeriod): Promise<GameStatsResponse> {
  const data = await apiRequest<GameStatsResponse>(apiBase, `/api/dev/games/stats?period=${period}`, {
    headers: authHeaders(token),
    cache: "no-store",
  });
  if (data?.period !== period || !Array.isArray(data.games)) throw new Error("Invalid game statistics");
  return data;
}

export async function updateGameStatus(apiBase: string, token: string, slug: string, status: GameStatus): Promise<GameStatusEntry & { updated_at: string }> {
  const saved = await apiRequest<GameStatusEntry & { updated_at: string }>(apiBase, `/api/dev/games/${encodeURIComponent(slug)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify({ status }),
  });
  if (saved?.slug !== slug || saved.status !== status) throw new Error("Invalid game status update");
  return saved;
}

export function gameManagementErrorMessage(error: unknown, action: "load statuses" | "load statistics" | "save the status"): string {
  if (isApiError(error)) {
    if (error.status === 401) return "Your session has expired. Sign in again.";
    if (error.status === 403) return "This account does not have developer access.";
    if (error.status === 404) return "The requested game or Games Control endpoint is unavailable.";
  }
  return `Could not ${action}. Try again.`;
}
