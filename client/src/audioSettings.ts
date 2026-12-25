// Shared audio settings for the Game Arena.
//
// One place for the Music volume (lobby / in-game background music) and the Game volume
// (sound effects). Values are 0..1, saved in localStorage on the web (AsyncStorage on native),
// and every player can read them or subscribe to changes so sliders apply live.
//
// Music and Game volume are saved in localStorage on the web and mirrored into first-party
// preference cookies, so returning visitors keep their exact levels across reloads and visits.
//
// The old "Music on / Music off" button is gone; music now follows only the Music volume slider
// (0% = off). Anyone who had switched music off with that button (legacy arena_music_muted flag)
// is migrated to Music volume 0 so their music stays off until they raise the slider.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { Platform } from "react-native";

export type AudioSettings = {
  /** 0..1 multiplier applied on top of the lobby / in-game base music level. */
  musicVolume: number;
  /** 0..1 multiplier for game sound effects. */
  gameVolume: number;
  /** Legacy: true only while an old "Music off" choice has not been migrated. Always false once migrated. */
  musicMuted: boolean;
};

export const MUSIC_VOLUME_KEY = "arena_music_volume";
export const GAME_VOLUME_KEY = "arena_game_volume";
export const MUSIC_MUTED_KEY = "arena_music_muted";

const DEFAULTS: AudioSettings = { musicVolume: 1, gameVolume: 1, musicMuted: false };

let current: AudioSettings = { ...DEFAULTS };
const listeners = new Set<(settings: AudioSettings) => void>();

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

function parseVolume(raw: string | null | undefined, fallback: number): number {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  // Stored as 0..100 (percent) so it is easy to read in devtools; 0..1 is accepted too.
  return clampVolume(value / 100);
}

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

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
    // Settings still apply for this visit if cookies are unavailable.
  }
}

function clearCookie(key: string) {
  try {
    if (typeof document === "undefined") return;
    document.cookie = key + "=; Max-Age=0; Path=/; SameSite=Lax";
  } catch {
    // Ignore.
  }
}

function readLocal(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

/** Web: localStorage first, then the preference cookie (covers cleared site storage). */
function readWeb(key: string): string | null {
  const local = readLocal(key);
  if (local !== null && local !== "") return local;
  return readCookie(key);
}

function writeWeb(key: string, value: string) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Settings still apply for this visit if storage is unavailable.
  }
  writeCookie(key, value);
}

function removeWeb(key: string) {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(key);
  } catch {
    // Ignore.
  }
  clearCookie(key);
}

function emit() {
  const snapshot = { ...current };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // One broken listener must not stop the others.
    }
  }
}

/** Old "Music off" choice, from localStorage or a cookie. */
let legacyMuted = false;

function migrateLegacyMute(musicVolume: number): number {
  if (!legacyMuted) return musicVolume;
  // Keep the person's earlier "music off" choice: start at 0%. The legacy flag is cleared
  // once they raise Music volume above 0 in Settings.
  if (musicVolume !== 0) persist(MUSIC_VOLUME_KEY, "0");
  return 0;
}

function loadInitial() {
  if (Platform.OS === "web") {
    legacyMuted = readWeb(MUSIC_MUTED_KEY) === "1";
    current = {
      musicVolume: migrateLegacyMute(parseVolume(readWeb(MUSIC_VOLUME_KEY), DEFAULTS.musicVolume)),
      gameVolume: parseVolume(readWeb(GAME_VOLUME_KEY), DEFAULTS.gameVolume),
      musicMuted: false,
    };
    // Mirror saved levels into cookies so they are remembered even if site storage is cleared.
    if (readLocal(MUSIC_VOLUME_KEY) !== null) writeCookie(MUSIC_VOLUME_KEY, readLocal(MUSIC_VOLUME_KEY)!);
    if (readLocal(GAME_VOLUME_KEY) !== null) writeCookie(GAME_VOLUME_KEY, readLocal(GAME_VOLUME_KEY)!);
    if (typeof window !== "undefined") {
      // Keep other tabs in sync.
      window.addEventListener("storage", (event) => {
        if (event.key !== null && ![MUSIC_VOLUME_KEY, GAME_VOLUME_KEY, MUSIC_MUTED_KEY].includes(event.key)) return;
        legacyMuted = readWeb(MUSIC_MUTED_KEY) === "1";
        const next: AudioSettings = {
          musicVolume: legacyMuted ? 0 : parseVolume(readWeb(MUSIC_VOLUME_KEY), DEFAULTS.musicVolume),
          gameVolume: parseVolume(readWeb(GAME_VOLUME_KEY), DEFAULTS.gameVolume),
          musicMuted: false,
        };
        if (
          next.musicVolume !== current.musicVolume ||
          next.gameVolume !== current.gameVolume ||
          next.musicMuted !== current.musicMuted
        ) {
          current = next;
          emit();
        }
      });
    }
    return;
  }
  void Promise.all([
    AsyncStorage.getItem(MUSIC_VOLUME_KEY),
    AsyncStorage.getItem(GAME_VOLUME_KEY),
    AsyncStorage.getItem(MUSIC_MUTED_KEY),
  ])
    .then(([music, game, muted]) => {
      legacyMuted = muted === "1";
      let musicVolume = parseVolume(music, current.musicVolume);
      if (legacyMuted && musicVolume !== 0) {
        musicVolume = 0;
        persist(MUSIC_VOLUME_KEY, "0");
      }
      current = {
        musicVolume,
        gameVolume: parseVolume(game, current.gameVolume),
        musicMuted: false,
      };
      emit();
    })
    .catch(() => undefined);
}

loadInitial();

function persist(key: string, value: string) {
  if (Platform.OS === "web") {
    writeWeb(key, value);
    return;
  }
  void AsyncStorage.setItem(key, value).catch(() => undefined);
}

const toPercent = (value: number) => String(Math.round(value * 100));

export function getAudioSettings(): AudioSettings {
  return { ...current };
}

/** 0..1. Multiply every game sound effect's own level by this. */
export function getGameVolume(): number {
  return current.gameVolume;
}

/** 0..1. Music players multiply their base level by this. 0 means music is off. */
export function getMusicVolume(): number {
  return current.musicVolume;
}

/** @deprecated The music mute button was removed; music is off exactly when Music volume is 0. */
export function isMusicMuted(): boolean {
  return current.musicVolume <= 0;
}

/** 0..1 music level. Same as getMusicVolume(); kept for existing callers. */
export function getEffectiveMusicVolume(): number {
  return current.musicVolume;
}

function clearLegacyMute() {
  if (!legacyMuted) return;
  legacyMuted = false;
  if (Platform.OS === "web") removeWeb(MUSIC_MUTED_KEY);
  else void AsyncStorage.removeItem(MUSIC_MUTED_KEY).catch(() => undefined);
}

export function setMusicVolume(value: number) {
  const next = clampVolume(value);
  persist(MUSIC_VOLUME_KEY, toPercent(next));
  // Raising the slider above 0 is the new "music on": forget the old mute flag.
  if (next > 0) clearLegacyMute();
  if (next === current.musicVolume) return;
  current = { ...current, musicVolume: next };
  emit();
}

export function setGameVolume(value: number) {
  const next = clampVolume(value);
  persist(GAME_VOLUME_KEY, toPercent(next));
  if (next === current.gameVolume) return;
  current = { ...current, gameVolume: next };
  emit();
}

/** @deprecated Kept for compatibility. Muting sets Music volume to 0; unmuting does nothing by itself. */
export function setMusicMuted(muted: boolean) {
  if (muted) setMusicVolume(0);
}

/** Calls the listener whenever any audio setting changes. Returns an unsubscribe function. */
export function subscribeAudioSettings(listener: (settings: AudioSettings) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook: re-renders when audio settings change. */
export function useAudioSettings(): AudioSettings {
  const [settings, setSettings] = useState<AudioSettings>(getAudioSettings);
  useEffect(() => {
    setSettings(getAudioSettings());
    return subscribeAudioSettings(setSettings);
  }, []);
  return settings;
}

let testContext: AudioContext | null = null;

/** Short, soft two-note chime at the current game volume, so the level can be heard while adjusting. */
export function playTestSound() {
  if (typeof window === "undefined") return;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  try {
    testContext ??= new Ctor();
    const ctx = testContext;
    void ctx.resume();
    const level = current.gameVolume;
    if (level <= 0) return;
    const now = ctx.currentTime;
    const notes = [880, 1318.5];
    notes.forEach((hz, index) => {
      const start = now + index * 0.11;
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = hz;
      const overtone = ctx.createOscillator();
      overtone.type = "triangle";
      overtone.frequency.value = hz * 2;
      const overtoneGain = ctx.createGain();
      overtoneGain.gain.value = 0.12;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.35 * level, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
      osc.connect(gain);
      overtone.connect(overtoneGain).connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      overtone.start(start);
      osc.stop(start + 0.5);
      overtone.stop(start + 0.5);
    });
  } catch {
    // Sound is optional.
  }
}
