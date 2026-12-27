import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { BoostPriceList } from "./arenaBoostModel";

export function listBoostPrices(apiBase: string, token: string): Promise<BoostPriceList> {
  return apiRequest(apiBase, "/api/dev/boosts", { headers: authHeaders(token), cache: "no-store" });
}

export function saveBoostPrices(
  apiBase: string, token: string, changes: { game: string; boost: string; cost: number | null }[],
): Promise<BoostPriceList> {
  return apiRequest(apiBase, "/api/dev/boosts", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify({ changes }),
  });
}

export function boostPriceErrorMessage(error: unknown, action: "load" | "save"): string {
  const failed = action === "load" ? "Could not load boost prices." : "Could not save. Your changes are still here.";
  if (!isApiError(error)) return failed + " Check your connection and try again.";
  if (error.status === 401) return "Your session has expired. Sign in with Google again.";
  if (error.status === 403) return "This account does not have developer access.";
  if (error.status === 404) return "The Arena Boost API is not available on this server yet.";
  if (error.status === 429) return error.detail;
  return failed + " (error " + error.status + ")";
}
