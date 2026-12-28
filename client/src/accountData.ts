import { Platform } from "react-native";
import { apiRequest } from "./api";
import { authHeaders } from "./auth";

export const ACCOUNT_DELETE_CONFIRMATION = "DELETE";
export const ACCOUNT_EXPORT_FILENAME = "game-arena-account-data.json";

export type AccountExport = {
  exported_at: string;
  retention_policy: Record<string, unknown>;
  account: { id: number; display_name: string; created_at: string };
  identities: { provider: string }[];
  sessions: { provider: string; created_at: string; expires_at: string }[];
  wallet: Record<string, unknown> | null;
  scores: Record<string, unknown>[];
  private_feedback: Record<string, unknown>[];
};

export type AccountDataIdentity = { apiBase: string; ownerKey: string; sessionToken: string };

export function sameAccountDataIdentity(left: AccountDataIdentity, right: AccountDataIdentity): boolean {
  return Boolean(left.ownerKey && left.sessionToken) &&
    left.apiBase === right.apiBase && left.ownerKey === right.ownerKey && left.sessionToken === right.sessionToken;
}

// Pending display work is valid only for the mounted consent context.
export function createAccountDataGuard() {
  let generation = 0;
  return {
    capture: () => generation,
    invalidate: () => { generation += 1; },
    isCurrent: (captured: number) => captured === generation,
  };
}

export function accountDeleteConfirmed(value: string): boolean {
  return value.trim() === ACCOUNT_DELETE_CONFIRMATION;
}

export async function exportAccountData(apiBase: string, token: string, ownerKey: string): Promise<AccountExport> {
  return apiRequest<AccountExport>(apiBase, "/api/account/data", {
    headers: { ...authHeaders(token), "X-Expected-Account": ownerKey },
  });
}

export async function deleteAccount(
  apiBase: string,
  token: string,
  confirm: string,
  ownerKey: string,
): Promise<{ status: string }> {
  return apiRequest<{ status: string }>(apiBase, "/api/account/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token), "X-Expected-Account": ownerKey },
    body: JSON.stringify({ confirm }),
  });
}

/** Download the export on web. Native callers display the JSON in Settings instead. */
export function downloadAccountExport(payload: AccountExport): "downloaded" | "ready" {
  const json = JSON.stringify(payload, null, 2);
  if (Platform.OS === "web" && typeof document !== "undefined") {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = ACCOUNT_EXPORT_FILENAME;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return "downloaded";
  }
  return "ready";
}
