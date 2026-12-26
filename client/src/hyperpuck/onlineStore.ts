// App-level Hyper Puck online session. Lives outside any screen component, so the queue
// keeps running while the player browses Game Arena or plays any other game.
import { useEffect, useState } from "react";
import { Interpolator, OnlineLink, PuckPredictor, newPlayerId, type MatchState, type QueueStatus, type Seat } from "./online";

export type OnlinePhase = "idle" | "searching" | "found" | "playing" | "over";
export type OnlineResult = { won: boolean; title: string; detail: string; you: number; them: number; opponent: string };

export type OnlineSession = {
  phase: OnlinePhase;
  position: number;
  waiting: number;
  since: number;
  transport: "websocket" | "http" | "connecting";
  error: string;
  opponent: string;
  opponentGone: boolean;
  score: { you: number; them: number };
  result: OnlineResult | null;
  matchId: string;
  seat: Seat;
  /** Increments each time a new match is found, so screens can react once. */
  foundSeq: number;
};

const initial = (): OnlineSession => ({
  phase: "idle",
  position: 1,
  waiting: 1,
  since: 0,
  transport: "connecting",
  error: "",
  opponent: "Opponent",
  opponentGone: false,
  score: { you: 0, them: 0 },
  result: null,
  matchId: "",
  seat: 1,
  foundSeq: 0,
});

let session: OnlineSession = initial();
let link: OnlineLink | null = null;
const listeners = new Set<() => void>();
const foundListeners = new Set<(opponent: string) => void>();

export const interp = new Interpolator();
export const puckPredictor = new PuckPredictor();
export const seenEvents = { current: 0 };
export const predicted: { current: { x: number; z: number } | null } = { current: null };

function emit() {
  listeners.forEach((fn) => fn());
}

function update(patch: Partial<OnlineSession>) {
  session = { ...session, ...patch };
  emit();
}

export function getOnlineSession(): OnlineSession {
  return session;
}

export function subscribeOnline(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function onMatchFound(fn: (opponent: string) => void): () => void {
  foundListeners.add(fn);
  return () => foundListeners.delete(fn);
}

export function useOnlineSession(): OnlineSession {
  const [value, setValue] = useState(session);
  useEffect(() => subscribeOnline(() => setValue(session)), []);
  return value;
}

const ACTIVE_KEY = "hyper-puck-online-active";
let lastApiBase = "";
let lastName = "Guest";
let requeuedAfterCancel = false;

let activeRoom = "";
function rememberActive(active: boolean) {
  try {
    if (active) sessionStorage.setItem(ACTIVE_KEY, JSON.stringify({ name: lastName, apiBase: lastApiBase, room: activeRoom }));
    else sessionStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function onlinePlayerId(): string {
  try {
    const saved = sessionStorage.getItem("hyper-puck-online-id");
    if (saved) return saved;
    const fresh = newPlayerId();
    sessionStorage.setItem("hyper-puck-online-id", fresh);
    return fresh;
  } catch {
    return newPlayerId();
  }
}

function finish(state: MatchState) {
  const seat = session.seat;
  const you = state.goals[seat - 1];
  const them = state.goals[2 - seat];
  const won = state.winner === seat;
  let title = won ? "VICTORY!" : "DEFEAT";
  let detail = won ? "You won the online match" : "Your opponent won the online match";
  if (state.reason === "forfeit") {
    title = won ? "OPPONENT LEFT" : "YOU LEFT";
    detail = won ? "Opponent left the match — You win!" : "You left the match";
  } else if (state.reason === "disconnect") {
    title = won ? "OPPONENT DISCONNECTED" : state.winner ? "DISCONNECTED" : "MATCH ENDED";
    detail = won ? "Opponent disconnected — You win!" : state.winner ? "You lost connection — match over" : "Both players disconnected";
  }
  if (state.winner === null) title = "MATCH ENDED";
  update({ result: { won, title, detail, you, them, opponent: state.opponent }, score: { you, them }, phase: "over" });
}

function onMessage(message: QueueStatus | MatchState | { type: "error"; detail: string }) {
  if ("type" in message && message.type === "error") {
    update({ error: String(message.detail || "Online play is unavailable right now") });
    return;
  }
  const state: MatchState | null = "type" in message && message.type === "state"
    ? message
    : "status" in message && (message.status === "matched" || message.status === "ended") ? message.state : null;
  if (!state) {
    if ("status" in message && message.status === "queued" && session.phase === "searching") {
      update({ position: message.position, waiting: message.waiting });
    } else if ("status" in message && message.status === "idle" && session.phase === "searching") {
      // Server dropped us from the queue: stop showing a stale queue.
      rememberActive(false);
      update({ phase: "idle", error: "You left the queue. Press Queue to try again." });
    }
    return;
  }
  if (session.matchId !== state.match_id) {
    interp.reset();
    puckPredictor.reset();
    predicted.current = null;
    seenEvents.current = 0;
    update({
      matchId: state.match_id,
      seat: state.seat,
      opponent: state.opponent,
      result: null,
      score: { you: 0, them: 0 },
      phase: "found",
      foundSeq: session.foundSeq + 1,
    });
    foundListeners.forEach((fn) => fn(state.opponent));
  }
  interp.push(state);
  const gone = !state.opponent_connected && state.phase !== "over";
  if (gone !== session.opponentGone) update({ opponentGone: gone });
  const you = state.goals[session.seat - 1];
  const them = state.goals[2 - session.seat];
  if (session.score.you !== you || session.score.them !== them) update({ score: { you, them } });
  if (session.phase === "found" && state.phase !== "countdown") update({ phase: "playing" });
  if (state.phase === "over" && session.phase !== "over") {
    finish(state);
    rememberActive(false);
    if (state.reason === "canceled_restart" && !requeuedAfterCancel) {
      // Server restart made the match unrecoverable: put the player straight back in the queue.
      requeuedAfterCancel = true;
      const apiBase = lastApiBase;
      const name = lastName;
      setTimeout(() => {
        if (session.phase === "over") void startQueue(apiBase, name);
      }, 2500);
    }
  }
}

export async function startQueue(apiBase: string, name: string, room = ""): Promise<void> {
  activeRoom = room;
  lastApiBase = apiBase;
  lastName = name || "Guest";
  rememberActive(true);
  link?.close();
  link = null;
  session = { ...initial(), phase: "searching", since: Date.now() };
  emit();
  const next = new OnlineLink(apiBase, (room ? "arena-" + room + "_" : "") + onlinePlayerId(), name || "Guest", onMessage);
  next.onTransport = (transport) => update({ transport });
  link = next;
  await next.join();
}

export function cancelQueue(): void {
  rememberActive(false);
  link?.close();
  link = null;
  session = initial();
  emit();
}

export function leaveMatch(): void {
  rememberActive(false);
  link?.leave();
  link?.close();
  link = null;
  session = initial();
  emit();
}

export function sendOnlineInput(target: { x: number; z: number } | null, keys: { x: number; z: number }): void {
  link?.sendInput(target, keys);
}

export function queueClock(since: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}


/**
 * After a page reload the in-memory session is gone, but the server keeps the queue ticket
 * and match in Postgres. If this tab was queued or playing, rejoin with the same player id;
 * the server returns the existing ticket or match instead of creating a new one.
 */
export function resumeOnlineIfActive(): void {
  if (session.phase !== "idle") return;
  let saved: { name?: string; apiBase?: string; room?: string } | null = null;
  try {
    const raw = sessionStorage.getItem(ACTIVE_KEY);
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  if (!saved) return;
  void startQueue(saved.apiBase || "", saved.name || "Guest", saved.room);
}
