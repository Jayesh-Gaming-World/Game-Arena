import { apiRequest } from "./api";
import { authHeaders } from "./auth";

export const CURRENCY_CODE = "AC";
export const CURRENCY_NAME = "Arena Currency";

export type WalletBadge = {
  id: string;
  name: string;
  description: string;
  reward_ac: number;
  earned: boolean;
  earned_at: string | null;
};

export type WalletState = {
  currency: string;
  currency_name: string;
  balance: number;
  newly_earned: WalletBadge[];
  badges: WalletBadge[];
  challenge?: DailyChallenge | null;
  challenges?: DailyChallenge[];
  newly_completed?: DailyChallenge[];
};

export function walletHeaders(token: string, guestId: string): Record<string, string> {
  if (token) {
    return authHeaders(token);
  }
  if (guestId) {
    return { "X-Guest-Id": guestId };
  }
  return {};
}

export async function loadWallet(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet", {
    headers: walletHeaders(token, guestId),
  });
}

export async function recordPlay(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/play", {
    method: "POST",
    headers: walletHeaders(token, guestId),
  });
}

export async function recordStreak(
  apiBase: string,
  token: string,
  guestId: string,
  streak: number,
): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/streak", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(token, guestId) },
    body: JSON.stringify({ streak }),
  });
}

export type DailyChallenge = {
  id: string;
  name: string;
  description: string;
  metric: string;
  reward_ac: number;
  progress: number;
  target: number;
  completed: boolean;
  claimed: boolean;
  day: string;
  resets_at: string;
};

export type ShotEvent = {
  event_id: string;
  made: boolean;
  session_finished: boolean;
  token: string;
  guestId: string;
};

export function newShotEventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function recordShot(apiBase: string, shot: ShotEvent): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/shot", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(shot.token, shot.guestId) },
    body: JSON.stringify({
      event_id: shot.event_id,
      made: shot.made,
      session_finished: shot.session_finished,
    }),
  });
}

export async function loadBullseyeChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/bullseye", {
    headers: walletHeaders(token, guestId),
  });
}

export async function recordBullseyeDart(
  apiBase: string,
  token: string,
  guestId: string,
  dart: { event_id: string; score: number; bullseye: boolean; game_finished: boolean; game_score: number },
): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/bullseye", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(token, guestId) },
    body: JSON.stringify(dart),
  });
}

export async function loadGalaxyChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/galaxy", {
    headers: walletHeaders(token, guestId),
  });
}

export async function recordGalaxyProgress(
  apiBase: string,
  token: string,
  guestId: string,
  progress: { event_id: string; kills: number; bosses: number; game_finished: boolean; game_score: number },
): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/galaxy", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(token, guestId) },
    body: JSON.stringify(progress),
  });
}

export async function loadTurboChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/turbo", {
    headers: walletHeaders(token, guestId),
  });
}

export async function recordTurboProgress(
  apiBase: string,
  token: string,
  guestId: string,
  progress: { event_id: string; distance: number; near_misses: number; game_finished: boolean; game_score: number },
): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/turbo", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(token, guestId) },
    body: JSON.stringify(progress),
  });
}

export async function loadBowlingChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/bowling", {
    headers: walletHeaders(token, guestId),
  });
}

export async function recordBowlingRoll(
  apiBase: string,
  token: string,
  guestId: string,
  roll: { event_id: string; pins: number; strikes: number; spares: number; game_finished: boolean; game_score: number },
): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/bowling", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...walletHeaders(token, guestId) },
    body: JSON.stringify(roll),
  });
}
