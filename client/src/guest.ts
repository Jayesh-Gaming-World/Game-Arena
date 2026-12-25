import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";

const GUEST_KEY = "arena-guest-id";

// A phone opening the development server over LAN HTTP lacks crypto.randomUUID.
// getRandomValues is still available there. Keep native and HTTPS on Expo's UUID API.
export function newGuestUuid(): string {
  if (typeof document === "undefined" || typeof globalThis.crypto?.randomUUID === "function") {
    return Crypto.randomUUID();
  }
  const bytes = Crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export async function loadOrCreateGuestId(): Promise<string> {
  const existing = await AsyncStorage.getItem(GUEST_KEY);
  if (existing) {
    return existing;
  }
  const created = newGuestUuid();
  await AsyncStorage.setItem(GUEST_KEY, created);
  return created;
}
