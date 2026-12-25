import { Platform } from "react-native";

export type ClientPlatform = "web" | "android" | "ios";

export function clientPlatform(): ClientPlatform {
  if (Platform.OS === "android" || Platform.OS === "ios") {
    return Platform.OS;
  }
  return "web";
}

export function defaultApiBase(): string {
  const platform = clientPlatform();
  if (platform === "android") {
    return "http://10.0.2.2:8000";
  }
  if (platform === "ios") {
    return "http://127.0.0.1:8000";
  }
  if (typeof window !== "undefined") {
    const port = window.location?.port ?? "";
    // The exported web game is served by FastAPI, including when Docker
    // publishes that app on a host port other than 8000. Use this same site.
    // Expo web on Metro still points at the local API.
    if (port === "8081" || port === "19006") {
      return "http://127.0.0.1:8000";
    }
    return "";
  }
  return "http://127.0.0.1:8000";
}

export function resolveApiBase(saved: string | null): string {
  const fallback = defaultApiBase();
  if (saved === null) {
    return fallback;
  }
  const trimmed = saved.trim().replace(/\/$/, "");
  // A saved default from an earlier visit can point at port 8000 even when
  // this web game is served on another port by the same backend.
  if (
    fallback === "" &&
    (trimmed === "" ||
      trimmed === "http://127.0.0.1:8000" ||
      trimmed === "http://localhost:8000")
  ) {
    return "";
  }
  return saved;
}

/**
 * An HTTP error response from the API. `message` stays the raw response body, as before,
 * so existing callers that show `error.message` keep working. `status` and `detail`
 * let callers tell a 429 rate limit apart from other failures.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly retryAfterSeconds: number | null;

  constructor(status: number, body: string, retryAfterSeconds: number | null = null) {
    super(body);
    this.name = "ApiError";
    this.status = status;
    this.detail = apiErrorDetail(body);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Pull FastAPI's `detail` out of a JSON error body; fall back to the raw text. */
export function apiErrorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { detail?: unknown };
    const detail = parsed?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map(item => (item && typeof item === "object" && typeof (item as { msg?: unknown }).msg === "string" ? (item as { msg: string }).msg : ""))
        .filter(Boolean)
        .join(" ");
    }
  } catch {
    // Not JSON (for example an HTML error page from a proxy).
  }
  return body.trim();
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return null;
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError || (
    typeof error === "object" && error !== null && (error as { name?: unknown }).name === "ApiError" &&
    typeof (error as { status?: unknown }).status === "number"
  );
}

export async function apiRequest<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  // Include the HttpOnly session cookie, also when the web dev server calls the API on another port.
  const response = await fetch(`${base.replace(/\/$/, "")}${path}`, { credentials: "include", ...init });
  if (!response.ok) {
    throw new ApiError(response.status, await response.text(), parseRetryAfter(response.headers?.get?.("Retry-After") ?? null));
  }
  return response.json() as Promise<T>;
}

export const FEEDBACK_MESSAGE_LIMIT = 1000;

/** Visible character count for the feedback message, e.g. "0 / 1,000". */
export function feedbackCharacterCount(message: string, limit: number = FEEDBACK_MESSAGE_LIMIT) {
  const count = message.length;
  const atLimit = count >= limit;
  const formattedLimit = limit.toLocaleString("en-US");
  return {
    count,
    atLimit,
    label: `${count.toLocaleString("en-US")} / ${formattedLimit}`,
    warning: atLimit ? `You've reached the ${formattedLimit}-character limit.` : "",
  };
}

/**
 * User-facing message for a failed feedback submission. Distinguishes HTTP 429 rate
 * limiting from other server errors and from offline/network failures. Callers must
 * keep the draft message.
 */
export function feedbackSubmitErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 429) {
      const wait = error.retryAfterSeconds;
      const when = wait && wait > 0
        ? `in about ${wait.toLocaleString("en-US")} second${wait === 1 ? "" : "s"}`
        : "in a minute or so";
      return `You're sending feedback too quickly. Please try again ${when}. Your message is still here.`;
    }
    if (error.status === 401 || error.status === 403) {
      return "Your session could not be verified. Please sign in again and resend. Your message is still here.";
    }
    if (error.status === 422) {
      return "Your feedback could not be accepted. Please check the message and try again. Your message is still here.";
    }
    if (error.status >= 500) {
      return "The server could not save your feedback right now. Please try again later. Your message is still here.";
    }
    return `Could not send feedback (error ${error.status}). Please try again later. Your message is still here.`;
  }
  return "Could not send feedback. Check your internet connection and try again. Your message is still here.";
}
