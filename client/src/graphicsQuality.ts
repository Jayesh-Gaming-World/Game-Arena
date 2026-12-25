// Shared graphics quality setting for the Game Arena.
//
// Modes: "auto" (default), "high", "medium", and "low" (Data Saver). "auto" resolves to "low" when the
// browser reports Data Saver (navigator.connection.saveData) or a 2G / slow-2G connection,
// "medium" on touch-first browsers, otherwise "high".
//
// The choice is saved in localStorage on the web (AsyncStorage on native) and mirrored into a
// first-party 1-year cookie, the same way the Music and Game volume settings persist.
//
// In Low mode the lobby draws flat tiles with no artwork, snow or effects; games render at a
// reduced pixel ratio without shadows, antialiasing, bloom or mirrors; the model loader fetches
// the small copies in assets/models/low (or nothing, where a procedural stand-in exists); and
// <html data-graphics-quality="low"> lets CSS drop blur, glows and transitions.

import { useEffect, useState } from "react";

export type GraphicsQualityPreference = "auto" | "high" | "medium" | "low";
export type GraphicsQuality = "high" | "medium" | "low";

export const GRAPHICS_QUALITY_KEY = "arena_graphics_quality";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
const PREFERENCES: GraphicsQualityPreference[] = ["auto", "high", "medium", "low"];

type ConnectionInfo = { saveData?: boolean; effectiveType?: string; addEventListener?: (type: string, listener: () => void) => void };

let preference: GraphicsQualityPreference = "auto";
let resolved: GraphicsQuality = "high";
const listeners = new Set<(quality: GraphicsQuality, preference: GraphicsQualityPreference) => void>();

function isPreference(value: unknown): value is GraphicsQualityPreference {
  return typeof value === "string" && (PREFERENCES as string[]).includes(value);
}

function connection(): ConnectionInfo | undefined {
  try {
    if (typeof navigator === "undefined") return undefined;
    return (navigator as Navigator & { connection?: ConnectionInfo }).connection;
  } catch {
    return undefined;
  }
}

/** Pure resolution rule, exported for tests. */
export function resolveGraphicsQuality(
  pref: GraphicsQualityPreference,
  info: { saveData?: boolean; effectiveType?: string } | undefined | null,
  touchFirst = false,
): GraphicsQuality {
  if (pref === "high" || pref === "medium" || pref === "low") return pref;
  if (info?.saveData === true) return "low";
  if (info?.effectiveType === "slow-2g" || info?.effectiveType === "2g") return "low";
  return touchFirst ? "medium" : "high";
}

function readCookie(key: string): string | null {
  try {
    if (typeof document === "undefined" || typeof document.cookie !== "string") return null;
    for (const part of document.cookie.split(";")) {
      const [name, ...rest] = part.trim().split("=");
      if (name === key) return decodeURIComponent(rest.join("="));
    }
  } catch {
    // Ignore unreadable cookies.
  }
  return null;
}

function writeCookie(key: string, value: string) {
  try {
    if (typeof document === "undefined") return;
    const secure = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
    document.cookie = key + "=" + encodeURIComponent(value) + "; Max-Age=" + COOKIE_MAX_AGE + "; Path=/; SameSite=Lax" + secure;
  } catch {
    // The setting still applies for this visit if cookies are unavailable.
  }
}

function readLocal(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function readStored(): string | null {
  const local = readLocal(GRAPHICS_QUALITY_KEY);
  if (local !== null && local !== "") return local;
  return readCookie(GRAPHICS_QUALITY_KEY);
}

function writeStored(value: string) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(GRAPHICS_QUALITY_KEY, value);
  } catch {
    // Ignore unavailable storage.
  }
  writeCookie(GRAPHICS_QUALITY_KEY, value);
}

function applyDocumentFlag() {
  try {
    if (typeof document === "undefined" || !document.documentElement) return;
    document.documentElement.setAttribute("data-graphics-quality", resolved);
    if (resolved === "low") document.documentElement.setAttribute("data-low-quality", "true");
    else document.documentElement.removeAttribute("data-low-quality");
  } catch {
    // Ignore.
  }
}

function emit() {
  for (const listener of listeners) {
    try {
      listener(resolved, preference);
    } catch {
      // One broken listener must not stop the others.
    }
  }
}

function recompute(notify: boolean) {
  const touchFirst = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  const next = resolveGraphicsQuality(preference, connection(), touchFirst);
  const changed = next !== resolved;
  resolved = next;
  applyDocumentFlag();
  if (changed && notify) emit();
}

function loadInitial() {
  const stored = readStored();
  preference = isPreference(stored) ? stored : "auto";
  // Mirror a saved choice into the cookie so it survives cleared site storage.
  if (isPreference(readLocal(GRAPHICS_QUALITY_KEY))) writeCookie(GRAPHICS_QUALITY_KEY, preference);
  recompute(false);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (event: StorageEvent) => {
      if (event.key !== null && event.key !== GRAPHICS_QUALITY_KEY) return;
      const next = readStored();
      const pref = isPreference(next) ? next : "auto";
      if (pref === preference) return;
      preference = pref;
      const before = resolved;
      recompute(false);
      if (resolved !== before || true) emit();
    });
    const info = connection();
    try {
      info?.addEventListener?.("change", () => {
        if (preference !== "auto") return;
        recompute(true);
      });
    } catch {
      // Network Information API is optional.
    }
  }
  // Native apps: restore from AsyncStorage (loaded lazily so web bundles and tests stay simple).
  if (typeof document === "undefined") {
    void import("@react-native-async-storage/async-storage")
      .then(({ default: AsyncStorage }) => AsyncStorage.getItem(GRAPHICS_QUALITY_KEY))
      .then((value) => {
        if (!isPreference(value) || value === preference) return;
        preference = value;
        recompute(false);
        emit();
      })
      .catch(() => undefined);
  }
}

loadInitial();

export function getGraphicsQualityPreference(): GraphicsQualityPreference {
  return preference;
}

export function setGraphicsQualityPreference(pref: GraphicsQualityPreference) {
  const next = isPreference(pref) ? pref : "auto";
  preference = next;
  if (typeof document !== "undefined") {
    writeStored(next);
  } else {
    void import("@react-native-async-storage/async-storage")
      .then(({ default: AsyncStorage }) => AsyncStorage.setItem(GRAPHICS_QUALITY_KEY, next))
      .catch(() => undefined);
  }
  recompute(false);
  emit();
}

/** The effective quality right now (with "auto" resolved). */
export function getGraphicsQuality(): GraphicsQuality {
  return resolved;
}

export function isLowQualityMode(): boolean {
  return resolved === "low";
}

/** Calls the listener whenever the preference or the effective quality changes. Returns unsubscribe. */
export function subscribeGraphicsQuality(
  listener: (quality: GraphicsQuality, preference: GraphicsQualityPreference) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export type GraphicsQualityState = {
  preference: GraphicsQualityPreference;
  quality: GraphicsQuality;
  low: boolean;
  medium: boolean;
  /** True only for the full flagship look: post-processing, mirrors and full-size assets. */
  high: boolean;
};

/** React hook: re-renders when the graphics quality setting changes. */
export function useGraphicsQuality(): GraphicsQualityState {
  const read = (): GraphicsQualityState => ({ preference, quality: resolved, low: resolved === "low", medium: resolved === "medium", high: resolved === "high" });
  const [state, setState] = useState<GraphicsQualityState>(read);
  useEffect(() => {
    setState(read());
    return subscribeGraphicsQuality(() => setState(read()));
  }, []);
  return state;
}

/** Share of CSS pixels Low mode renders in each direction: 0.66 shades under half the pixels of 1x. */
export const LOW_PIXEL_RATIO = 0.66;
/** Medium renders between 0.85x and 1x, so high-density screens are not shaded at 2x. */
export const MEDIUM_PIXEL_RATIO: [number, number] = [0.85, 1];

/**
 * Resolution and shadow settings for a game's <Canvas>. React Three Fiber applies them again
 * whenever they change, so switching modes takes effect on a stage that is already open.
 */
export function useCanvasQuality<S extends boolean | "percentage">(shadows: S) {
  const { low, medium } = useGraphicsQuality();
  return {
    dpr: (low ? LOW_PIXEL_RATIO : medium ? MEDIUM_PIXEL_RATIO : [1, 2]) as number | [number, number],
    shadows: (low ? false : shadows) as S | false,
  };
}
