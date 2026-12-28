/** Private account info is fetched on demand and retained only for the open Settings view. */
export type AccountInfo = {
  gamer_id: string | null;
  provider: "google" | "facebook" | "apple";
  email: string | null;
  member_since: string;
  session_started_at: string;
  gamer_id_changes_remaining: number;
  gamer_id_next_change_at: string | null;
};

export type AccountInfoResult = { status: "ready"; info: AccountInfo } | { status: "error" };

export function validAccountEmail(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 254 || /\s/.test(value)) return null;
  const parts = value.split("@");
  return parts.length === 2 && Boolean(parts[0]) && Boolean(parts[1]) ? value : null;
}

export function maskAccountEmail(value: unknown): string {
  const email = validAccountEmail(value);
  if (!email) return "Not shared";
  const [local, domain] = email.split("@");
  const chars = Array.from(local);
  // Always conceal at least one character, including short email names.
  const prefix = chars.slice(0, Math.min(2, chars.length - 1)).join("");
  return `${prefix}••••@${domain}`;
}

export function matchesAccountGamerId(returnedGamerId: unknown, currentName: unknown): boolean {
  return typeof returnedGamerId === "string" && returnedGamerId.length > 0 && returnedGamerId === currentName;
}

export function formatAccountProvider(value: unknown): string {
  if (value === "google") return "Google";
  if (value === "facebook") return "Facebook";
  if (value === "apple") return "Apple";
  return "Unavailable";
}

/** Render dates in the player's local calendar. Never invent a missing date. */
export function formatAccountDate(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "Unavailable";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "Unavailable";
}

export function formatRemainingChanges(value: unknown): string {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? String(value) : "Unavailable";
}

/** Cleanup aborts the in-flight request and ignores any result that arrives anyway. */
export function watchAccountInfo(
  load: (signal: AbortSignal) => Promise<AccountInfo>,
  onResult: (result: AccountInfoResult) => void,
): () => void {
  const controller = new AbortController();
  let active = true;
  void Promise.resolve()
    .then(() => { if (active) return load(controller.signal); })
    .then(info => {
      if (active) onResult(info && typeof info === "object" ? { status: "ready", info } : { status: "error" });
    }, () => {
      // Never show raw backend errors, which could include private information.
      if (active) onResult({ status: "error" });
    });
  return () => {
    active = false;
    controller.abort();
  };
}
