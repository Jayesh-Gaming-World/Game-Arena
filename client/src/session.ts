import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { apiRequest } from "./api";
import type { SessionOwner } from "./startupSession";

const SESSION_KEY = "mini-basketball-session";
const COOKIE_CHOICE_KEY = "mini-basketball-cookie-choice";
// Not a credential: only records whether the server last confirmed an account or a guest here.
const SESSION_OWNER_KEY = "arena-session-owner";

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

async function readValue(): Promise<string | null> {
  if (Platform.OS === "web") {
    return AsyncStorage.getItem(SESSION_KEY);
  }
  return SecureStore.getItemAsync(SESSION_KEY);
}

async function writeValue(value: string | null): Promise<void> {
  if (Platform.OS === "web") {
    if (value === null) {
      await AsyncStorage.removeItem(SESSION_KEY);
      return;
    }
    await AsyncStorage.setItem(SESSION_KEY, value);
    return;
  }
  if (value === null) {
    await SecureStore.deleteItemAsync(SESSION_KEY);
    return;
  }
  await SecureStore.setItemAsync(SESSION_KEY, value);
}

export async function loadSessionToken(apiBase = ""): Promise<string> {
  if (Platform.OS !== "web") {
    return (await readValue()) ?? "";
  }
  // A session saved by an earlier version moves into the cookie once.
  const legacy = await readValue();
  if (legacy) {
    try {
      await apiRequest(apiBase, "/api/auth/cookie", {
        method: "POST",
        headers: { Authorization: `Bearer ${legacy}`, ...(await cookieRememberHeaders()) },
      });
      await writeValue(null);
      return COOKIE_SESSION;
    } catch {
      await writeValue(null);
    }
  }
  // The cookie, if any, is checked by asking the server for the profile.
  return COOKIE_SESSION;
}

export async function loadSessionOwner(): Promise<SessionOwner> {
  // Native apps keep a token only while signed in, so having one already means an account.
  if (Platform.OS !== "web") return "account";
  try {
    const saved = await AsyncStorage.getItem(SESSION_OWNER_KEY);
    return saved === "account" || saved === "guest" ? saved : "";
  } catch {
    return "";
  }
}

export async function saveSessionOwner(owner: "account" | "guest"): Promise<void> {
  if (Platform.OS !== "web") return;
  try {
    await AsyncStorage.setItem(SESSION_OWNER_KEY, owner);
  } catch {
    // Startup then falls back to the saved name and guest choice.
  }
}

export async function saveSessionToken(token: string): Promise<void> {
  await saveSessionOwner("account");
  if (Platform.OS === "web") {
    // The server already set the cookie on login.
    await writeValue(null);
    return;
  }
  await writeValue(token);
}

export async function clearSessionToken(): Promise<void> {
  await saveSessionOwner("guest");
  await writeValue(null);
}
