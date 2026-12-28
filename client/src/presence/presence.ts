import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { apiRequest } from "../api";
import { authHeaders } from "../auth";
import {
  classifyActivity,
  readDeviceSpecs,
  type GamePresence,
  type PresenceActivity,
  type ShellState,
} from "./presenceModel";

const SESSION_KEY = "arena-presence-session";
const HEARTBEAT_MS = 25_000;
const HIDDEN_HEARTBEAT_MS = 60_000;

import { pending, useQueues } from "../club/duel";
import { useOnlineSession } from "../hyperpuck/onlineStore";
import type { GameMode } from "./presenceModel";

const SCREEN_GAME: Record<string, [string, string]> = {
  bullseye: ["bullseye", "Bullseye"],
  galaxy: ["galaxy_blitz", "Galaxy Blitz"],
  turbo: ["turbo_rush", "Turbo Rush"],
  bowling: ["strike_zone", "Strike Zone"],
  cricket: ["cricket_smash", "Cricket Smash"],
  penalty: ["penalty_kings", "Penalty Kings"],
  hyperpuck: ["hyper_puck", "Hyper Puck"],
  sunken: ["sunken_signal", "Sunken Signal"],
  ember: ["ember_circuit", "Ember Circuit"],
  skybound: ["skybound_courier", "Skybound Courier"],
  archive: ["echoes_archive", "Echoes of the Archive"],
};

const QUEUE_GAME: Record<string, string> = {
  basketball: "game", bullseye: "bullseye", strike_zone: "bowling", penalty: "penalty", cricket: "cricket",
  galaxy_blitz: "galaxy", turbo_rush: "turbo", pool_masters: "club", spin_clash: "club", arrow_legends: "club", mini_golf_paradise: "club",
};

function has(selector: string) {
  return !!document.querySelector(selector);
}

function textHas(selector: string, text: string) {
  return Array.from(document.querySelectorAll(selector)).some((node) => (node.textContent ?? "").includes(text));
}

/**
 * Read what the open game is doing from its rendered setup, play and game-over markers,
 * plus the shared online queue state. Games themselves stay untouched.
 */
export function observeGame(
  screen: string,
  club: { slug: string; title: string } | null,
  online: { game: string; phase: string } | null,
  hyperPuckOnline: boolean,
): GamePresence | null {
  if (screen === "club") {
    if (!club) return null;
    const started = has("#club-field");
    const mode: GameMode = online && online.game === club.slug ? "1v1" : "solo";
    return { slug: club.slug, label: club.title, playing: started, mode };
  }
  const entry = SCREEN_GAME[screen];
  if (!entry) return null;
  const [slug, label] = entry;
  const duel = !!online && QUEUE_GAME[online.game] === screen;
  let playing = true;
  let mode: GameMode = duel ? "1v1" : "solo";
  switch (screen) {
    case "sunken": case "ember": case "skybound": case "archive":
      playing = has("#story-active-stage");
      break;
    case "bowling": {
      const twoPlayers = textHas("#bowling-board", "Player 2");
      if (!duel && twoPlayers) mode = "dual";
      playing = !has("#bowling-gameover") && !(duel && textHas("#bowling-stage", "FINAL"));
      break;
    }
    case "bullseye":
      playing = !textHas("#bullseye-hud", "Game over");
      break;
    case "cricket":
      playing = !textHas("#cricket-panel", "MATCH SETUP");
      break;
    case "penalty":
      playing = duel ? !textHas("#game-scroll", "FULL TIME") : !textHas("#game-scroll", "Start shootout") && !textHas("#game-scroll", "FULL TIME") && !textHas("#game-scroll", "PENALTY KING!");
      break;
    case "hyperpuck":
      if (hyperPuckOnline) {
        mode = "1v1";
        playing = true;
      } else {
        playing = !textHas("#hyperpuck-base", "DROP THE PUCK") && !textHas("#hyperpuck-base", "PLAY AGAIN");
      }
      break;
    case "galaxy":
      playing = has("#galaxy-flying") || (!textHas("#game-scroll", "LAUNCH") && !textHas("#game-scroll", "GAME OVER"));
      break;
    case "turbo":
      playing = !textHas("#game-scroll", "START RACE") && !textHas("#game-scroll", "WRECKED");
      break;
  }
  return { slug, label, playing, mode };
}

function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

let memorySessionId = "";

/** One id per browser tab, kept in sessionStorage so reloads continue the same session. */
export function presenceSessionId(): string {
  try {
    const stored = window.sessionStorage.getItem(SESSION_KEY);
    if (stored && /^[0-9a-f-]{36}$/i.test(stored)) return stored;
    const id = newId();
    window.sessionStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    if (!memorySessionId) memorySessionId = newId();
    return memorySessionId;
  }
}

let cachedGpu: string | null | undefined;

/** Renderer string, read once from an existing canvas when possible; never creates a visible element. */
function gpuRenderer(): string | null {
  if (cachedGpu !== undefined) return cachedGpu;
  cachedGpu = null;
  try {
    const existing = document.querySelector("canvas");
    const gl = (existing?.getContext("webgl2") || existing?.getContext("webgl")) as WebGLRenderingContext | null;
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const renderer = info && gl ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
    if (typeof renderer === "string") cachedGpu = renderer.replace(/ANGLE \(|\)$/g, "").slice(0, 80);
  } catch {
    cachedGpu = null;
  }
  return cachedGpu;
}

export type PresenceIdentity = { displayName: string; token: string; guestId?: string };
export type ObservedPlaySession = { id: string; active: boolean; mode: "solo" | "1v1" };

export type PresenceHeartbeatProps = {
  apiBase: string;
  shell: ShellState;
  identity: PresenceIdentity;
  enabled: boolean;
  club?: { slug: string; title: string } | null;
  getPlaySession?: () => ObservedPlaySession | null;
};

/**
 * Sends heartbeats for this tab while the app is open. Web only.
 * Rendered as its own leaf so presence never re-renders the Arena or a running game.
 */
export function PresenceHeartbeat({ apiBase, shell, identity, enabled, club = null, getPlaySession }: PresenceHeartbeatProps) {
  const queues = useQueues();
  const onlineSession = useOnlineSession();
  const active = Platform.OS === "web" && enabled && typeof window !== "undefined";
  const matched = queues.find((q) => !pending(q) && q.phase !== "end" && q.phase !== "waiting");
  const latest = useRef({ shell, club, identity, apiBase, matched: null as { game: string; phase: string } | null, hyperOnline: false, getPlaySession });
  latest.current = {
    shell,
    club,
    identity,
    apiBase,
    matched: matched ? { game: matched.game, phase: matched.phase } : null as { game: string; phase: string } | null,
    hyperOnline: onlineSession.phase === "found" || onlineSession.phase === "playing",
    getPlaySession,
  };
  const sendRef = useRef<(() => void) | null>(null);
  const lastKey = useRef("");
  const lastPlayingRun = useRef<string | null>(null);

  const currentActivity = () => {
    const now = latest.current;
    const game = observeGame(now.shell.screen, now.club, now.matched, now.hyperOnline);
    const activity: PresenceActivity = classifyActivity(now.shell, game);
    const run = now.getPlaySession?.() ?? null;
    const playing = !!run?.active && !!activity.game_slug && document.visibilityState !== "hidden";
    if (now.getPlaySession && activity.game_slug) {
      activity.activity_state = playing ? "playing" : "hanging_out";
      activity.game_mode = playing && run ? (activity.game_mode === "dual" ? "dual" : run.mode) : "none";
    }
    return { activity, run, playing };
  };

  const currentKey = (current: ReturnType<typeof currentActivity>) => {
    const { identity } = latest.current;
    return [activityKey(current.activity), identity.displayName, identity.token, identity.guestId, current.run?.id, current.playing].join("|");
  };

  useEffect(() => {
    if (!active) return;
    const sessionId = presenceSessionId();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let inFlight = false;
    let queued = false;

    const payload = () => {
      const specs = readDeviceSpecs(navigator as never, window, window.screen, gpuRenderer());
      const current = currentActivity();
      lastKey.current = currentKey(current);
      const runId = current.playing ? current.run?.id : lastPlayingRun.current ?? current.run?.id;
      lastPlayingRun.current = current.playing ? runId ?? null : null;
      return {
        session_id: sessionId,
        display_name: latest.current.identity.displayName || undefined,
        ...current.activity,
        play_session_id: runId,
        play_active: current.playing,
        ...specs,
      };
    };

    const schedule = () => {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void beat(), document.visibilityState === "hidden" ? HIDDEN_HEARTBEAT_MS : HEARTBEAT_MS);
    };

    const beat = async () => {
      if (stopped) return;
      if (inFlight) {
        // Don't drop a change made while a heartbeat is in flight; send one follow-up.
        queued = true;
        return;
      }
      inFlight = true;
      try {
        await apiRequest(latest.current.apiBase, "/api/presence/heartbeat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders(latest.current.identity.token),
            ...(latest.current.identity.guestId ? { "X-Guest-Id": latest.current.identity.guestId } : {}),
          },
          body: JSON.stringify(payload()),
          keepalive: true,
        });
      } catch {
        // Presence is best effort and must never disturb play.
      } finally {
        inFlight = false;
        if (queued && !stopped) {
          queued = false;
          void beat();
        } else {
          schedule();
        }
      }
    };

    const leave = () => {
      try {
        const url = latest.current.apiBase.replace(/\/$/, "") + "/api/presence/leave";
        const body = JSON.stringify({ session_id: sessionId });
        // text/plain keeps the beacon a simple request, so it also works cross-origin.
        if (navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: "text/plain" }));
        else void fetch(url, { method: "POST", body, headers: { "Content-Type": "text/plain" }, keepalive: true, credentials: "include" });
      } catch { /* leaving is best effort */ }
    };

    const onVisibility = () => { void beat(); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void beat(); };

    // Watch rendered game state without React state, so nothing re-renders because of presence.
    const watch = setInterval(() => {
      const key = currentKey(currentActivity());
      if (key !== lastKey.current) void beat();
    }, 2000);

    sendRef.current = () => void beat();
    void beat();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      clearInterval(watch);
      sendRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [active]);

  const key = active ? currentKey(currentActivity()) : "";
  useEffect(() => {
    if (!active) return;
    if (lastKey.current && key !== lastKey.current) sendRef.current?.();
  }, [key, active]);

  return null;
}

function activityKey(activity: PresenceActivity) {
  return activity.activity_state + "|" + activity.game_slug + "|" + activity.game_mode + "|" + activity.activity_label;
}
