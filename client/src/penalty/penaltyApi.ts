import { apiRequest, clientPlatform, defaultApiBase } from "../api";
import { loadProfile } from "../auth";
import { loadOrCreateGuestId } from "../guest";
import { loadSessionToken } from "../session";
import { loadPreferences } from "../storage";
import { newShotEventId, walletHeaders, type WalletState } from "../wallet";

// Client for the Penalty Kings leaderboard and Penalty Kings daily challenges.

export type PenaltyLeaderboardEntry = {
  rank: number;
  player_name: string;
  score: number;
  platform: string;
  created_at: string;
};

export type PenaltyIdentity = { apiBase: string; token: string; guestId: string };

export { newShotEventId };

// Same API base and identity the rest of the app uses.
export async function loadPenaltyIdentity(): Promise<PenaltyIdentity> {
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

export async function loadPenaltyLeaderboard(id: PenaltyIdentity, limit = 10): Promise<PenaltyLeaderboardEntry[]> {
  return apiRequest<PenaltyLeaderboardEntry[]>(id.apiBase, `/api/leaderboard?game=penalty&limit=${limit}`);
}

export async function submitPenaltyScore(id: PenaltyIdentity, playerName: string, score: number, goals: number): Promise<unknown> {
  return apiRequest(id.apiBase, "/api/scores", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(id.token, id.guestId) },
    body: JSON.stringify({
      game: "penalty",
      player_name: playerName.trim() || "Guest",
      score,
      platform: clientPlatform(),
      shots_made: goals,
      shots_taken: 10,
    }),
  });
}

export async function loadPenaltyChallenges(id: PenaltyIdentity): Promise<WalletState> {
  return apiRequest<WalletState>(id.apiBase, "/api/wallet/penalty", {
    headers: walletHeaders(id.token, id.guestId),
  });
}

export async function recordPenaltyKick(
  id: PenaltyIdentity,
  report: { event_id: string; kicks: number; goals: number; crowns: number; game_score: number; game_finished: boolean },
): Promise<WalletState> {
  return apiRequest<WalletState>(id.apiBase, "/api/wallet/penalty", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(id.token, id.guestId) },
    body: JSON.stringify(report),
  });
}
