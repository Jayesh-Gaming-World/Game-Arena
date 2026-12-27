import { apiRequest, clientPlatform } from "../api";
import type { BoostWallet } from "../boosts/useBoosts";
import { newShotEventId, type WalletState } from "../wallet";

// Hyper Puck V2 keeps its own leaderboard and daily challenges. The app supplies the signed-in
// player or guest through the shared wallet context.

export type Entry = { rank: number; player_name: string; score: number };
export type Report = { goals?: number; matches_finished?: number; matches_won?: number; game_score: number };

const json = (wallet: BoostWallet) => ({ "Content-Type": "application/json", ...wallet.headers() });

export const loadLeaderboard = (wallet: BoostWallet) =>
  apiRequest<Entry[]>(wallet.apiBase, "/api/leaderboard?game=hyper_puck_v2&limit=10");

export const loadChallenges = (wallet: BoostWallet) =>
  apiRequest<WalletState>(wallet.apiBase, "/api/wallet/hyper_puck_v2", { headers: wallet.headers(), cache: "no-store" });

export const recordProgress = (wallet: BoostWallet, report: Report) =>
  apiRequest<WalletState>(wallet.apiBase, "/api/wallet/hyper_puck_v2", {
    method: "POST", headers: json(wallet), body: JSON.stringify({ event_id: newShotEventId(), ...report }),
  });

export const submitScore = (wallet: BoostWallet, playerName: string, score: number, goals: number, conceded: number) =>
  apiRequest(wallet.apiBase, "/api/scores", {
    method: "POST",
    headers: json(wallet),
    body: JSON.stringify({
      game: "hyper_puck_v2", player_name: playerName.trim() || "Guest", score, platform: clientPlatform(),
      shots_made: goals, shots_taken: goals + conceded,
    }),
  });
