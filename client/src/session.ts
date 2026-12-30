import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { apiRequest } from "./api";
import { COOKIE_CHOICE_KEY, LEGACY_WEB_SESSION, prepareStorage, SESSION_KEY } from "./storageKeys";

export function prepareSession(): Promise<boolean> {
  return prepareStorage(AsyncStorage, Platform.OS === "web" ? undefined : {
    getItem: SecureStore.getItemAsync,
    setItem: SecureStore.setItemAsync,
    removeItem: SecureStore.deleteItemAsync,
  });
}

// Whether the person agreed to cookies that remember their sign-in. null means they have not chosen yet.
export type CookieChoice = "accepted" | "declined" | null;

export async function loadCookieChoice(): Promise<CookieChoice> {
  if (Platform.OS !== "web") {
    return "accepted";
  }
  try {
    const saved = await AsyncStorage.getItem(COOKIE_CHOICE_KEY);
    return saved === "accepted" || saved === "declined" ? saved : null;
  } catch {
    return null;
  }
}

export async function saveCookieChoice(choice: "accepted" | "declined"): Promise<void> {
  if (Platform.OS !== "web") {
    return;
  }
  try {
    await AsyncStorage.setItem(COOKIE_CHOICE_KEY, choice);
  } catch {
    // The choice still applies for this visit.
  }
}

// Sent with sign-in so the server keeps the cookie for 30 days only when cookies were accepted.
export async function cookieRememberHeaders(): Promise<Record<string, string>> {
  if (Platform.OS !== "web") {
    return {};
  }
  return (await loadCookieChoice()) === "accepted" ? { "X-Cookie-Remember": "yes" } : {};
}

// After the choice changes, switch the current sign-in cookie between 30 days and this browser session only.
export async function applyCookieChoice(apiBase: string, remember: boolean): Promise<void> {
  if (Platform.OS !== "web") {
    return;
  }
  try {
    await apiRequest(apiBase, "/api/auth/cookie-choice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ remember }),
    });
  } catch {
    // Without the server the existing cookie stays as it was set.
  }
}

// On the web the session lives in an HttpOnly cookie set by the server, which page scripts
// cannot read. This marker means "signed in through the cookie" and is never sent as a token.
export const COOKIE_SESSION = "cookie-session";

export async function loadSessionToken(apiBase = ""): Promise<string> {
  if (Platform.OS !== "web") {
    return (await SecureStore.getItemAsync(SESSION_KEY)) ?? "";
  }
  // A session saved by an earlier version moves into the cookie once.
  const legacy = await AsyncStorage.getItem(LEGACY_WEB_SESSION);
  if (legacy) {
    try {
      await apiRequest(apiBase, "/api/auth/cookie", {
        method: "POST",
        headers: { Authorization: `Bearer ${legacy}`, ...(await cookieRememberHeaders()) },
      });
      await clearSessionToken();
      return COOKIE_SESSION;
    } catch {
      await clearSessionToken();
    }
  }
  // The cookie, if any, is checked by asking the server for the profile.
  return COOKIE_SESSION;
}

export async function saveSessionToken(token: string): Promise<void> {
  if (Platform.OS === "web") {
    // The server already set the cookie on login.
    await clearSessionToken();
    return;
  }
  await SecureStore.setItemAsync(SESSION_KEY, token);
}

export async function clearSessionToken(): Promise<void> {
  if (Platform.OS === "web") {
    await AsyncStorage.removeItem(LEGACY_WEB_SESSION);
    return;
  }
  await SecureStore.deleteItemAsync(SESSION_KEY);
}
