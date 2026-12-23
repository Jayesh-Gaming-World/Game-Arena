import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const SESSION_KEY = "mini-basketball-session";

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

export async function loadSessionToken(): Promise<string> {
  return (await readValue()) ?? "";
}

export async function saveSessionToken(token: string): Promise<void> {
  await writeValue(token);
}

export async function clearSessionToken(): Promise<void> {
  await writeValue(null);
}
