/** A message the sign-in code wrote for the player. Anything else thrown during sign-in may be raw. */
export class SignInError extends Error {}

const TRY_AGAIN = "Sign-in failed. Please try again.";

/** Short text for a failed sign-in. Never shows a response body or a browser error message. */
export function signInErrorMessage(error: unknown): string {
  if (error instanceof SignInError) return error.message;
  const { name, status, detail, retryAfterSeconds: wait } = (error ?? {}) as {
    name?: string; status?: number; detail?: string; retryAfterSeconds?: number | null;
  };
  if (name === "TypeError" || name === "AbortError") {
    // fetch rejects with these when no response arrived.
    return "Could not reach the server. Check your internet connection and try again.";
  }
  if (name !== "ApiError" || !status) return TRY_AGAIN;
  if (status === 429) {
    return "Too many sign-in attempts. Please try again " +
      (wait ? "in about " + wait + " second" + (wait === 1 ? "" : "s") : "in a minute or so") + ".";
  }
  if (status >= 500) return "Sign-in is not available right now. Please try again in a few minutes.";
  // An error page or unknown JSON falls back to the raw body, so keep only a short plain sentence.
  return detail && detail.length <= 200 && !/[<>{}[\]]/.test(detail) ? detail : TRY_AGAIN;
}
