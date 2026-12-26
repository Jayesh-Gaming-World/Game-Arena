import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { ActivePlayer } from "../presence/presenceModel";

export type ActivePlayersSummary = {
  total_online: number; playing: number; hanging_out: number; solo: number; dual: number; one_v_one: number;
  desktop: number; mobile: number; tablet: number;
};

export type ActivePlayersResponse = { summary: ActivePlayersSummary; players: ActivePlayer[]; active_window_seconds: number };

export function listActivePlayers(apiBase: string, token: string): Promise<ActivePlayersResponse> {
  return apiRequest(apiBase, "/api/dev/active-players", { headers: authHeaders(token), cache: "no-store" });
}

export function activePlayersErrorMessage(error: unknown): string {
  if (!isApiError(error)) return "Could not load active players. Check your connection and try again.";
  if (error.status === 401) return "Your session has expired. Sign in with Google again.";
  if (error.status === 403) return "This account does not have developer access.";
  if (error.status === 404) return "The active players API is not available on this server yet.";
  return "Could not load active players (error " + error.status + "). Try again shortly.";
}
