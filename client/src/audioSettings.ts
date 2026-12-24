// Shared audio settings for the Game Arena.
//
// One place for the Music volume (lobby / in-game background music) and the Game volume
// (sound effects). Values are 0..1, saved in localStorage on the web (AsyncStorage on native),
// and every player can read them or subscribe to changes so sliders apply live.
//
// Music mute is the existing "Music on / Music off" toggle. It is kept here so the Settings
// panel and the toggle always agree. The lobby music keeps playing silently while muted.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { Platform } from "react-native";

export type AudioSettings = {
  /** 0..1 multiplier applied on top of the lobby / in-game base music level. */
  musicVolume: number;
  /** 0..1 multiplier for game sound effects. */
  gameVolume: number;
  /** True while the "Music off" toggle is active. */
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

function readWeb(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeWeb(key: string, value: string) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Settings still apply for this visit if storage is unavailable.
  }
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

function loadInitial() {
  if (Platform.OS === "web") {
    current = {
      musicVolume: parseVolume(readWeb(MUSIC_VOLUME_KEY), DEFAULTS.musicVolume),
      gameVolume: parseVolume(readWeb(GAME_VOLUME_KEY), DEFAULTS.gameVolume),
      musicMuted: readWeb(MUSIC_MUTED_KEY) === "1",
    };
    if (typeof window !== "undefined") {
      // Keep other tabs in sync.
      window.addEventListener("storage", (event) => {
        if (event.key !== null && ![MUSIC_VOLUME_KEY, GAME_VOLUME_KEY, MUSIC_MUTED_KEY].includes(event.key)) return;
        const next: AudioSettings = {
          musicVolume: parseVolume(readWeb(MUSIC_VOLUME_KEY), DEFAULTS.musicVolume),
          gameVolume: parseVolume(readWeb(GAME_VOLUME_KEY), DEFAULTS.gameVolume),
          musicMuted: readWeb(MUSIC_MUTED_KEY) === "1",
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
      current = {
        musicVolume: parseVolume(music, current.musicVolume),
        gameVolume: parseVolume(game, current.gameVolume),
        musicMuted: muted === "1",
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

/** 0..1. Music players multiply their base level by this (the mute toggle is separate). */
export function getMusicVolume(): number {
  return current.musicVolume;
}

export function isMusicMuted(): boolean {
  return current.musicMuted;
}

/** 0..1 music level including the mute toggle: 0 while muted. */
export function getEffectiveMusicVolume(): number {
  return current.musicMuted ? 0 : current.musicVolume;
}

export function setMusicVolume(value: number) {
  const next = clampVolume(value);
  persist(MUSIC_VOLUME_KEY, toPercent(next));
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

export function setMusicMuted(muted: boolean) {
  persist(MUSIC_MUTED_KEY, muted ? "1" : "0");
  if (muted === current.musicMuted) return;
  current = { ...current, musicMuted: muted };
  emit();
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
