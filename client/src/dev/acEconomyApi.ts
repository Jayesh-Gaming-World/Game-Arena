import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { EconomyReport, Period } from "./acEconomyModel";

export function loadEconomy(apiBase: string, token: string, period: Period): Promise<EconomyReport> {
  return apiRequest(apiBase, "/api/dev/ac-economy?period=" + period, { headers: authHeaders(token), cache: "no-store" });
}

export function economyErrorMessage(error: unknown): string {
  const failed = "Could not load the AC economy.";
  if (!isApiError(error)) return failed + " Check your connection and try again.";
  if (error.status === 401) return "Your session has expired. Sign in with Google again.";
  if (error.status === 403) return "This account does not have developer access.";
  if (error.status === 404) return "The AC Economy API is not available on this server yet.";
  return failed + " (error " + error.status + ")";
}
