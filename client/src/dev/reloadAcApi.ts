import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { ReloadEntry, ReloadResult, ReloadUser } from "./reloadAcModel";

export function searchReloadUsers(apiBase: string, token: string, query: string): Promise<{ users: ReloadUser[] }> {
  return apiRequest(apiBase, "/api/dev/ac-reload/users?limit=20&q=" + encodeURIComponent(query), {
    headers: authHeaders(token), cache: "no-store",
  });
}

export function listReloads(apiBase: string, token: string): Promise<{ reloads: ReloadEntry[] }> {
  return apiRequest(apiBase, "/api/dev/ac-reload/history?limit=25", { headers: authHeaders(token), cache: "no-store" });
}

export function grantAc(
  apiBase: string, token: string, grant: { target_user_id: number; amount_ac: number; note?: string },
): Promise<ReloadResult> {
  return apiRequest(apiBase, "/api/dev/ac-reload", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify(grant),
  });
}

export const isReloadRefused = (error: unknown) => isApiError(error) && error.status === 403;

export function reloadErrorMessage(error: unknown, action: "load" | "grant"): string {
  const failed = action === "load" ? "Could not load accounts." : "Could not confirm the grant.";
  // A grant whose reply was lost may still have been applied, so never suggest a blind retry.
  const next = action === "load" ? " Check your connection and try again." : " Check Recent reloads before trying again.";
  if (!isApiError(error)) return failed + next;
  if (error.status === 401) return "Your session has expired. Sign in with Google again.";
  if (error.status === 403) return "Only a whitelisted developer email can reload AC.";
  if (error.status === 404) return action === "load" ? "The Reload AC API is not available on this server yet." : error.detail;
  if (error.status === 422) return "Enter a whole number from 1 to 10,000 AC.";
  return failed + " (error " + error.status + ")" + (action === "grant" ? next : "");
}
