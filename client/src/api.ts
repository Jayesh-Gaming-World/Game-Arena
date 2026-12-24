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
    // The exported web game is served by FastAPI, including when Docker
    // publishes that app on a host port other than 8000. Use this same site.
    // Expo web on Metro still points at the local API.
    if (port === "8081" || port === "19006") {
      return "http://127.0.0.1:8000";
    }
    return "";
  }
  return "http://127.0.0.1:8000";
}

export function resolveApiBase(saved: string | null): string {
  const fallback = defaultApiBase();
  if (saved === null) {
    return fallback;
  }
  const trimmed = saved.trim().replace(/\/$/, "");
  // A saved default from an earlier visit can point at port 8000 even when
  // this web game is served on another port by the same backend.
  if (
    fallback === "" &&
    (trimmed === "" ||
      trimmed === "http://127.0.0.1:8000" ||
      trimmed === "http://localhost:8000")
  ) {
    return "";
  }
  return saved;
}

export async function apiRequest<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  // Include the HttpOnly session cookie, also when the web dev server calls the API on another port.
  const response = await fetch(`${base.replace(/\/$/, "")}${path}`, { credentials: "include", ...init });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json() as Promise<T>;
}
