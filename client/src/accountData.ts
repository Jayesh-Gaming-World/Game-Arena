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

export function accountDeleteConfirmed(value: string): boolean {
  return value.trim() === ACCOUNT_DELETE_CONFIRMATION;
}

export async function exportAccountData(apiBase: string, token: string): Promise<AccountExport> {
  return apiRequest<AccountExport>(apiBase, "/api/account/data", {
    headers: authHeaders(token),
  });
}

export async function deleteAccount(
  apiBase: string,
  token: string,
  confirm: string,
): Promise<{ status: string }> {
  return apiRequest<{ status: string }>(apiBase, "/api/account/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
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
