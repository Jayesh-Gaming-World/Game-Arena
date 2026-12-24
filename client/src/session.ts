import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { apiRequest } from "./api";

const SESSION_KEY = "mini-basketball-session";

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
        headers: { Authorization: `Bearer ${legacy}` },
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

export async function saveSessionToken(token: string): Promise<void> {
  if (Platform.OS === "web") {
    // The server already set the cookie on login.
    await writeValue(null);
    return;
  }
  await writeValue(token);
}

export async function clearSessionToken(): Promise<void> {
  await writeValue(null);
}
