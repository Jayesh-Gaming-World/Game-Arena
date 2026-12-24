import { apiRequest, clientPlatform, defaultApiBase } from "../api";
import { loadProfile } from "../auth";
import { loadOrCreateGuestId } from "../guest";
import { loadSessionToken } from "../session";
import { loadPreferences } from "../storage";
import { newShotEventId, walletHeaders, type WalletState } from "../wallet";
import type { Overs } from "./match";

// Client for the Cricket Smash leaderboard and Cricket Smash daily challenges.
// The shared backend worker owns these endpoints; see /workspace/swarm-cricket/NOTES.md.

export type CricketLeaderboardEntry = {
  rank: number;
  player_name: string;
  score: number;
  platform: string;
  created_at: string;
  overs?: number;
  result?: "won" | "lost" | "tied";
};

export type CricketIdentity = { apiBase: string; token: string; guestId: string };

export type CricketMatchReport = {
  event_id: string;
  runs: number;
  sixes: number;
  fours: number;
  wickets: number;
  won: boolean;
  tied: boolean;
  overs: Overs;
  batted_first: boolean;
  score: number;
};

export type CricketScoreSubmit = {
  player_name: string;
  score: number;
  platform: string;
  runs: number;
  wickets: number;
  sixes: number;
  fours: number;
  overs: Overs;
  result: "won" | "lost" | "tied";
  batted_first: boolean;
};

export { newShotEventId };

// Same API base the rest of the app uses: the saved preference, resolved against this site.
export async function loadCricketIdentity(): Promise<CricketIdentity> {
  const saved = await loadPreferences().catch(() => ({ name: "", apiBase: null }));
  const apiBase = (saved.apiBase ?? defaultApiBase()).trim().replace(/\/$/, "") || defaultApiBase();
  const [stored, guestId] = await Promise.all([
    loadSessionToken(apiBase).catch(() => ""),
    loadOrCreateGuestId().catch(() => ""),
  ]);
  // On the web the session is an HttpOnly cookie, so ask the server whether it is signed in.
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

export async function loadCricketLeaderboard(id: CricketIdentity, limit = 10): Promise<CricketLeaderboardEntry[]> {
  return apiRequest<CricketLeaderboardEntry[]>(id.apiBase, `/api/cricket/leaderboard?limit=${limit}`);
}

export async function submitCricketScore(id: CricketIdentity, score: CricketScoreSubmit): Promise<unknown> {
  return apiRequest(id.apiBase, "/api/cricket/scores", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(id.token, id.guestId) },
    body: JSON.stringify({ ...score, platform: score.platform || clientPlatform() }),
  });
}

export async function loadCricketChallenges(id: CricketIdentity): Promise<WalletState> {
  return apiRequest<WalletState>(id.apiBase, "/api/wallet/cricket", {
    headers: walletHeaders(id.token, id.guestId),
  });
}

export async function recordCricketProgress(id: CricketIdentity, report: CricketMatchReport): Promise<WalletState> {
  return apiRequest<WalletState>(id.apiBase, "/api/wallet/cricket", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(id.token, id.guestId) },
    body: JSON.stringify(report),
  });
}

export type MatchTotals = {
  runs: number; // runs your team scored while batting
  lost: number; // wickets your team lost while batting
  sixes: number;
  fours: number;
  wickets: number; // wickets you took while bowling
  overs: Overs;
  won: boolean;
  tied: boolean;
  battedFirst: boolean;
};

// Leaderboard score: your batting runs, 2 bonus points per six, 10 for a win, 5 for a tie.
export function cricketScore(t: MatchTotals): number {
  return t.runs + 2 * t.sixes + (t.won ? 10 : t.tied ? 5 : 0);
}
