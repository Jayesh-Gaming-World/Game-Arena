import AsyncStorage from "@react-native-async-storage/async-storage";

const NAME_KEY = "mini-basketball-name";
const API_KEY = "mini-basketball-api";

export async function loadPreferences(): Promise<{ name: string; apiBase: string | null }> {
  const [name, apiBase] = await Promise.all([
    AsyncStorage.getItem(NAME_KEY),
    AsyncStorage.getItem(API_KEY),
  ]);
  return { name: name ?? "", apiBase };
}

export async function clearSavedName(): Promise<void> {
  await AsyncStorage.removeItem(NAME_KEY);
}

export async function savePreferences(name: string, apiBase: string): Promise<void> {
  await Promise.all([
    AsyncStorage.setItem(NAME_KEY, name),
    AsyncStorage.setItem(API_KEY, apiBase),
  ]);
}

const SHOT_QUEUE_KEY = "mini-basketball-pending-shots";

export async function loadPendingShots<T>(): Promise<T[]> {
  try {
    const raw = await AsyncStorage.getItem(SHOT_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function savePendingShots(shots: unknown[]): Promise<void> {
  try {
    await AsyncStorage.setItem(SHOT_QUEUE_KEY, JSON.stringify(shots));
  } catch {
    // Progress still syncs from memory if local storage is unavailable.
  }
}
