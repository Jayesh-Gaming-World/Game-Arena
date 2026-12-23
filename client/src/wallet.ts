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
