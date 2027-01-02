/** Gamer ID rules and wording shared by the picker and its tests. The server checks everything again. */
export const GAMER_ID_MIN = 3;
export const GAMER_ID_MAX = 20;
export const GAMER_ID_MAX_CHANGES = 5;
export const GAMER_ID_TAKEN = "Already taken — try another or generate a random one";

/** What a failed save means. "bad" needs a different ID; "retry" lets the player send the same ID again. */
export function saveFailure(httpStatus: number | null, detail = ""): { tone: "bad" | "retry"; message: string } {
  if (httpStatus === 409) return { tone: "bad", message: GAMER_ID_TAKEN };
  if (httpStatus === 422) return { tone: "bad", message: detail };
  return { tone: "retry", message: "Could not save. Try again." };
}

/** Why a typed value cannot be a Gamer ID, or "" when its format is fine. */
export function gamerIdFormatProblem(value: string): string {
  if (value.length < GAMER_ID_MIN || value.length > GAMER_ID_MAX) {
    return "Use " + GAMER_ID_MIN + " to " + GAMER_ID_MAX + " characters.";
  }
  if (!/^[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*$/.test(value)) {
    return "Use letters and numbers, with single _ or - only between them.";
  }
  return "";
}

export function unlockDate(value: string | null | undefined): string {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function changesLabel(remaining: number, nextAt: string | null | undefined): string {
  const left = remaining + " of " + GAMER_ID_MAX_CHANGES + " changes left this month";
  const date = unlockDate(nextAt);
  return remaining <= 0 && date ? left + " — next change available " + date : left;
}

/** The quota a 429 reply carries, or null when the body is something else. */
export function limitFromError(body: string): { remaining: number; nextAt: string | null } | null {
  try {
    const parsed = JSON.parse(body) as { changes_remaining?: unknown; next_available_at?: unknown };
    if (typeof parsed?.changes_remaining !== "number") return null;
    return {
      remaining: parsed.changes_remaining,
      nextAt: typeof parsed.next_available_at === "string" ? parsed.next_available_at : null,
    };
  } catch {
    return null;
  }
}
