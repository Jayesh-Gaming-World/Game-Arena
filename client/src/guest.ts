import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";

const GUEST_KEY = "arena-guest-id";

export async function loadOrCreateGuestId(): Promise<string> {
  const existing = await AsyncStorage.getItem(GUEST_KEY);
  if (existing) {
    return existing;
  }
  const created = Crypto.randomUUID();
  await AsyncStorage.setItem(GUEST_KEY, created);
  return created;
}
