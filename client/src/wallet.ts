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

export function newShotEventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function loadBullseyeChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/bullseye", {
    headers: walletHeaders(token, guestId),
  });
}

export async function loadGalaxyChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/galaxy", {
    headers: walletHeaders(token, guestId),
  });
}

export async function loadTurboChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/turbo", {
    headers: walletHeaders(token, guestId),
  });
}

export async function loadBowlingChallenges(apiBase: string, token: string, guestId: string): Promise<WalletState> {
  return apiRequest<WalletState>(apiBase, "/api/wallet/bowling", {
    headers: walletHeaders(token, guestId),
  });
}
