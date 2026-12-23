import { Platform } from "react-native";

export type ClientPlatform = "web" | "android" | "ios";

export function clientPlatform(): ClientPlatform {
  if (Platform.OS === "android" || Platform.OS === "ios") {
    return Platform.OS;
  }
  return "web";
}

export function defaultApiBase(): string {
  const platform = clientPlatform();
  if (platform === "android") {
    return "http://10.0.2.2:8000";
  }
  if (platform === "ios") {
    return "http://127.0.0.1:8000";
  }
  if (typeof window !== "undefined") {
    const port = window.location?.port ?? "";
    // FastAPI serves the exported web game on 8000, and a public HTTPS/HTTP
    // host uses the default ports. Leave the API URL blank so the page talks
    // to this same site. Expo web on Metro still points at the local API.
    if (port === "" || port === "80" || port === "443" || port === "8000") {
      return "";
    }
  }
  return "http://127.0.0.1:8000";
}

export async function apiRequest<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${base.replace(/\/$/, "")}${path}`, init);
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json() as Promise<T>;
}
