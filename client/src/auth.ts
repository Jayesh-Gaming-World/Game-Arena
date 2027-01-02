import * as AuthSession from "expo-auth-session";
import { Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { apiRequest } from "./api";
import { cookieRememberHeaders } from "./session";
import { guestSignInHeaders } from "./guestTransfer";
import { SignInError } from "./signInError";

WebBrowser.maybeCompleteAuthSession();

export type AuthProvider = "google" | "facebook" | "apple";

export type ProviderConfig = {
  enabled: boolean;
  client_id: string;
};

export type AuthProviders = {
  google: ProviderConfig;
  facebook: ProviderConfig;
  apple: ProviderConfig;
};

export type PlayerProfile = {
  progress_scope: string;
  display_name: string;
  provider: AuthProvider;
  games_played: number;
  best_score: number;
  average_score: number;
  /** True for whitelisted developers. Unlocks the Developer tools. */
  is_dev?: boolean;
  /** True for developers whose email may add AC (Developer > Reload AC). */
  can_reload_ac?: boolean;
  gamer_id?: string | null;
  /** True until a signed-in player confirms a Gamer ID. */
  needs_gamer_id?: boolean;
  gamer_id_changes_remaining?: number;
  gamer_id_next_change_at?: string | null;
};

export type LoginResponse = {
  token: string;
  player: PlayerProfile;
  new_account?: boolean;
  /** Guest AC the server moved into a brand-new account. Always 0 for an existing account. */
  guest_ac_transferred?: number;
};

const discoveries: Record<AuthProvider, AuthSession.DiscoveryDocument> = {
  google: {
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  },
  facebook: {
    authorizationEndpoint: "https://www.facebook.com/v21.0/dialog/oauth",
  },
  apple: {
    authorizationEndpoint: "https://appleid.apple.com/auth/authorize",
  },
};

export function authHeaders(token: string): Record<string, string> {
  // Web sessions are sent automatically in the HttpOnly cookie.
  return token && token !== "cookie-session" ? { Authorization: `Bearer ${token}` } : {};
}

export async function loadProviders(apiBase: string): Promise<AuthProviders> {
  return apiRequest<AuthProviders>(apiBase, "/api/auth/providers");
}

export async function loadProfile(apiBase: string, token: string, signal?: AbortSignal): Promise<PlayerProfile> {
  return apiRequest<PlayerProfile>(apiBase, "/api/me", { headers: authHeaders(token), signal });
}

export async function loadGamerIdSuggestions(apiBase: string, token: string, count: number): Promise<string[]> {
  const reply = await apiRequest<{ suggestions: string[] }>(
    apiBase, "/api/account/gamer-id/suggestions?count=" + count, { headers: authHeaders(token) });
  return reply.suggestions;
}

export function checkGamerId(apiBase: string, token: string, gamerId: string) {
  return apiRequest<{ gamer_id: string; valid: boolean; available: boolean; reason: string }>(
    apiBase, "/api/account/gamer-id/check?gamer_id=" + encodeURIComponent(gamerId), { headers: authHeaders(token) });
}

export async function saveGamerId(apiBase: string, token: string, gamerId: string): Promise<PlayerProfile> {
  const reply = await apiRequest<{ player: PlayerProfile }>(apiBase, "/api/account/gamer-id", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify({ gamer_id: gamerId }),
  });
  return reply.player;
}

export function logoutSession(apiBase: string, token: string, signal: AbortSignal) {
  return apiRequest<{ status: string }>(apiBase, "/api/auth/logout", {
    method: "POST",
    headers: authHeaders(token),
    signal,
  });
}

function providerLabel(provider: AuthProvider): string {
  if (provider === "google") {
    return "Google";
  }
  if (provider === "facebook") {
    return "Facebook";
  }
  return "Apple";
}

export async function signInWithProvider(
  apiBase: string,
  provider: AuthProvider,
  config: ProviderConfig,
  guestId = "",
): Promise<LoginResponse> {
  if (!config.enabled || !config.client_id) {
    throw new SignInError(`${providerLabel(provider)} sign-in is not set up yet.`);
  }

  // On web the popup returns to this same page (origin + path, no trailing slash), which is the
  // redirect URI to register with each provider. Native builds keep the minibasketball:// scheme.
  const redirectUri =
    Platform.OS === "web" && typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`.replace(/\/+$/, "")
      : AuthSession.makeRedirectUri({ scheme: "minibasketball" });
  const request = new AuthSession.AuthRequest({
    clientId: config.client_id,
    redirectUri,
    responseType:
      provider === "facebook" ? AuthSession.ResponseType.Token : AuthSession.ResponseType.IdToken,
    // Apple rejects response_mode=fragment when name or email is requested (it requires form_post,
    // which a static page cannot read). The Apple ID token already carries the email when shared.
    scopes:
      provider === "facebook" ? ["public_profile", "email"] : provider === "apple" ? [] : ["openid", "profile", "email"],
    usePKCE: false,
    extraParams:
      provider === "apple"
        ? { response_mode: "fragment" }
        : provider === "google"
          ? { nonce: Math.random().toString(36).slice(2) }
          : undefined,
  });

  // Web: a popup opened after an await loses the click's user activation, so browsers block it
  // ("Popup window was blocked..."). Send this tab to the provider instead and finish sign-in
  // with completeWebRedirectSignIn() when the provider redirects back.
  if (Platform.OS === "web" && typeof window !== "undefined") {
    return startWebRedirectSignIn(provider, config.client_id, redirectUri, guestId);
  }

  const result = await request.promptAsync(discoveries[provider]);
  if (result.type !== "success") {
    throw new SignInError(`${providerLabel(provider)} sign-in was cancelled.`);
  }

  const body =
    provider === "facebook"
      ? { provider, access_token: result.params.access_token }
      : { provider, id_token: result.params.id_token };

  if ((provider === "facebook" && !result.params.access_token) || (provider !== "facebook" && !result.params.id_token)) {
    throw new SignInError(`${providerLabel(provider)} sign-in did not return a token.`);
  }

  return apiRequest<LoginResponse>(apiBase, "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await cookieRememberHeaders()), ...guestSignInHeaders(guestId) },
    body: JSON.stringify(body),
  });
}

// ---------- Web: same-tab redirect sign-in ----------

const PENDING_OAUTH_KEY = "game_arena_pending_oauth";
// A pending redirect older than this is stale (for example the player closed the provider page).
const PENDING_OAUTH_MAX_AGE_MS = 15 * 60 * 1000;

type PendingOAuth = { provider: AuthProvider; state: string; nonce: string; ts: number; guestId?: string };

function randomToken(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function isProvider(value: unknown): value is AuthProvider {
  return value === "google" || value === "facebook" || value === "apple";
}

function readPendingOAuth(): PendingOAuth | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_OAUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingOAuth>;
    if (!isProvider(parsed.provider) || typeof parsed.state !== "string") return null;
    return {
      provider: parsed.provider,
      state: parsed.state,
      nonce: typeof parsed.nonce === "string" ? parsed.nonce : "",
      ts: typeof parsed.ts === "number" ? parsed.ts : 0,
      guestId: typeof parsed.guestId === "string" ? parsed.guestId : "",
    };
  } catch {
    return null;
  }
}

function clearPendingOAuth() {
  try {
    window.sessionStorage.removeItem(PENDING_OAUTH_KEY);
  } catch {
    // Storage can be unavailable in private modes; nothing to clear then.
  }
}

/** Builds the provider authorize URL with the same parameters AuthRequest used for the popup. */
export function buildWebAuthUrl(provider: AuthProvider, clientId: string, redirectUri: string, state: string, nonce: string): string {
  const params = new URLSearchParams();
  params.set("client_id", clientId);
  params.set("redirect_uri", redirectUri);
  params.set("response_type", provider === "facebook" ? "token" : "id_token");
  const scopes = provider === "facebook" ? ["public_profile", "email"] : provider === "apple" ? [] : ["openid", "profile", "email"];
  if (scopes.length) params.set("scope", scopes.join(" "));
  params.set("state", state);
  if (provider === "google") params.set("nonce", nonce);
  if (provider === "apple") params.set("response_mode", "fragment");
  return discoveries[provider].authorizationEndpoint + "?" + params.toString();
}

function startWebRedirectSignIn(provider: AuthProvider, clientId: string, redirectUri: string, guestId = ""): Promise<LoginResponse> {
  const state = provider + "." + randomToken();
  const nonce = randomToken();
  const url = buildWebAuthUrl(provider, clientId, redirectUri, state, nonce);
  try {
    // Remember the guest wallet that was active when sign-in started, so the server can move
    // its AC into the account if (and only if) this sign-in creates a brand-new account.
    const pending: PendingOAuth = { provider, state, nonce, ts: Date.now(), guestId: guestId.trim() };
    window.sessionStorage.setItem(PENDING_OAUTH_KEY, JSON.stringify(pending));
  } catch {
    // Without sessionStorage the provider in the state prefix still identifies the sign-in.
  }
  window.location.assign(url);
  // The page is navigating away; never resolve so the caller does not report a cancellation.
  return new Promise<LoginResponse>(() => undefined);
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(decodeURIComponent(escape(atob(padded)))) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Removes the OAuth fragment and any error query parameters from the address bar. */
function cleanRedirectUrl(query: URLSearchParams) {
  query.delete("error");
  query.delete("error_description");
  query.delete("error_reason");
  const search = query.toString();
  window.history.replaceState(null, "", window.location.pathname + (search ? "?" + search : ""));
}

/**
 * On web page load, finishes a sign-in that was started with a same-tab redirect.
 * Returns the login result, null when no redirect sign-in is pending, or throws a friendly error.
 */
export async function completeWebRedirectSignIn(apiBase: string, guestId = ""): Promise<LoginResponse | null> {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;

  const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
  const fragment = new URLSearchParams(hash);
  const query = new URLSearchParams(window.location.search);
  const hasToken = fragment.has("id_token") || fragment.has("access_token");
  const errorCode = fragment.get("error") ?? query.get("error");
  const pending = readPendingOAuth();

  if (!pending && !hasToken) {
    // An unrelated error in the URL is not ours to handle.
    return null;
  }
  if (pending && !hasToken && !errorCode) {
    // Came back without finishing (for example pressed Back on the provider page).
    clearPendingOAuth();
    return null;
  }

  const returnedState = fragment.get("state") ?? query.get("state");
  clearPendingOAuth();
  cleanRedirectUrl(query);

  let provider: AuthProvider | null = pending?.provider ?? null;
  if (!provider && returnedState) {
    const prefix = returnedState.split(".")[0];
    if (isProvider(prefix)) provider = prefix;
  }
  const label = provider ? providerLabel(provider) : "Sign-in";

  if (pending && Date.now() - pending.ts > PENDING_OAUTH_MAX_AGE_MS) {
    throw new SignInError(label + " sign-in took too long. Please try again.");
  }
  if (pending && returnedState !== null && returnedState !== pending.state) {
    throw new SignInError(label + " sign-in could not be verified. Please try again.");
  }
  if (pending && returnedState === null && !errorCode) {
    throw new SignInError(label + " sign-in could not be verified. Please try again.");
  }
  if (errorCode) {
    if (errorCode === "access_denied" || errorCode === "user_cancelled_authorize") {
      throw new SignInError(label + " sign-in was cancelled.");
    }
    const detail = fragment.get("error_description") ?? query.get("error_description");
    throw new SignInError(label + " sign-in failed" + (detail ? ": " + detail : ". Please try again."));
  }
  if (!provider) {
    throw new SignInError("Sign-in could not be completed. Please try signing in again.");
  }

  if (provider === "facebook") {
    const accessToken = fragment.get("access_token");
    if (!accessToken) throw new SignInError("Facebook sign-in did not return a token.");
    return apiRequest<LoginResponse>(apiBase, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await cookieRememberHeaders()), ...guestSignInHeaders(pending?.guestId || guestId) },
      body: JSON.stringify({ provider, access_token: accessToken }),
    });
  }

  const idToken = fragment.get("id_token");
  if (!idToken) throw new SignInError(providerLabel(provider) + " sign-in did not return a token.");
  if (provider === "google" && pending?.nonce) {
    const claims = decodeJwtPayload(idToken);
    if (claims && typeof claims.nonce === "string" && claims.nonce !== pending.nonce) {
      throw new SignInError("Google sign-in could not be verified. Please try again.");
    }
  }
  return apiRequest<LoginResponse>(apiBase, "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await cookieRememberHeaders()), ...guestSignInHeaders(pending?.guestId || guestId) },
    body: JSON.stringify({ provider, id_token: idToken }),
  });
}
