import * as AuthSession from "expo-auth-session";
import * as WebBrowser from "expo-web-browser";
import { apiRequest } from "./api";
import { cookieRememberHeaders } from "./session";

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
  display_name: string;
  provider: AuthProvider;
  games_played: number;
  best_score: number;
  average_score: number;
};

export type LoginResponse = {
  token: string;
  player: PlayerProfile;
  new_account?: boolean;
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

export async function loadProfile(apiBase: string, token: string): Promise<PlayerProfile> {
  return apiRequest<PlayerProfile>(apiBase, "/api/me", { headers: authHeaders(token) });
}

export async function saveDisplayName(
  apiBase: string,
  token: string,
  displayName: string,
): Promise<PlayerProfile> {
  return apiRequest<PlayerProfile>(apiBase, "/api/me/name", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: JSON.stringify({ display_name: displayName }),
  });
}

export async function logoutSession(apiBase: string, token: string): Promise<void> {
  if (!token) {
    return;
  }
  try {
    await apiRequest(apiBase, "/api/auth/logout", {
      method: "POST",
      headers: authHeaders(token),
    });
  } catch {
    // Local sign-out still continues if the API is offline.
  }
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
): Promise<LoginResponse> {
  if (!config.enabled || !config.client_id) {
    throw new Error(`${providerLabel(provider)} sign-in is not set up yet.`);
  }

  const redirectUri = AuthSession.makeRedirectUri({ scheme: "minibasketball" });
  const request = new AuthSession.AuthRequest({
    clientId: config.client_id,
    redirectUri,
    responseType:
      provider === "facebook" ? AuthSession.ResponseType.Token : AuthSession.ResponseType.IdToken,
    scopes: provider === "facebook" ? ["public_profile"] : ["openid", "profile", "email"],
    usePKCE: false,
    extraParams:
      provider === "apple"
        ? { response_mode: "fragment" }
        : provider === "google"
          ? { nonce: Math.random().toString(36).slice(2) }
          : undefined,
  });

  const result = await request.promptAsync(discoveries[provider]);
  if (result.type !== "success") {
    throw new Error(`${providerLabel(provider)} sign-in was cancelled.`);
  }

  const body =
    provider === "facebook"
      ? { provider, access_token: result.params.access_token }
      : { provider, id_token: result.params.id_token };

  if ((provider === "facebook" && !result.params.access_token) || (provider !== "facebook" && !result.params.id_token)) {
    throw new Error(`${providerLabel(provider)} sign-in did not return a token.`);
  }

  return apiRequest<LoginResponse>(apiBase, "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await cookieRememberHeaders()) },
    body: JSON.stringify(body),
  });
}
