import { apiRequest, clientPlatform, defaultApiBase } from "../api";
import { loadProfile } from "../auth";
import { loadOrCreateGuestId } from "../guest";
import { loadSessionToken } from "../session";
import { loadPreferences } from "../storage";
import { newShotEventId, walletHeaders, type WalletState } from "../wallet";

// Client for the Hyper Puck leaderboard and Hyper Puck daily challenges.

export type HyperPuckEntry = { rank: number; player_name: string; score: number; platform: string; created_at: string };
export type HyperPuckIdentity = { apiBase: string; token: string; guestId: string };
export type HyperPuckReport = {
  goals?: number;
  bank_shots?: number;
  power_smashes?: number;
  matches_finished?: number;
  matches_won?: number;
  game_score: number;
};

// Same API base and identity the rest of the app uses.
export async function loadIdentity(): Promise<HyperPuckIdentity> {
  const saved = await loadPreferences().catch(() => ({ name: "", apiBase: null }));
  const apiBase = (saved.apiBase ?? defaultApiBase()).trim().replace(/\/$/, "") || defaultApiBase();
  const [stored, guestId] = await Promise.all([
    loadSessionToken(apiBase).catch(() => ""),
    loadOrCreateGuestId().catch(() => ""),
  ]);
  let token = "";
  if (stored) {
    try {
      await loadProfile(apiBase, stored);
      token = stored;
    } catch {
      token = "";
    }
  }
  return { apiBase, token, guestId: token ? "" : guestId };
}

export function loadLeaderboard(id: HyperPuckIdentity, limit = 10): Promise<HyperPuckEntry[]> {
  return apiRequest<HyperPuckEntry[]>(id.apiBase, `/api/leaderboard?game=hyper_puck&limit=${limit}`);
}

export function submitScore(id: HyperPuckIdentity, playerName: string, score: number, goals: number, conceded: number): Promise<unknown> {
  return apiRequest(id.apiBase, "/api/scores", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(id.token, id.guestId) },
    body: JSON.stringify({
      game: "hyper_puck",
      player_name: playerName.trim() || "Guest",
      score,
      platform: clientPlatform(),
      shots_made: goals,
      shots_taken: goals + conceded,
    }),
  });
}

export function loadChallenges(id: HyperPuckIdentity): Promise<WalletState> {
  return apiRequest<WalletState>(id.apiBase, "/api/wallet/hyper_puck", { headers: walletHeaders(id.token, id.guestId) });
}

export function recordProgress(id: HyperPuckIdentity, report: HyperPuckReport): Promise<WalletState> {
  return apiRequest<WalletState>(id.apiBase, "/api/wallet/hyper_puck", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(id.token, id.guestId) },
    body: JSON.stringify({ event_id: newShotEventId(), ...report }),
  });
}
