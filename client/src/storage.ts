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

export async function savePreferences(name: string, apiBase: string): Promise<void> {
  await Promise.all([
    AsyncStorage.setItem(NAME_KEY, name),
    AsyncStorage.setItem(API_KEY, apiBase),
  ]);
}
