import { useQueues, type SharedPause } from "./duel";
import type { CarPose, RivalTrack } from "../turboRival";
import { useGameSessionOwnsOnline } from "../gameSessionContext";

export const SCREENS = {
  basketball: "game",
  bullseye: "bullseye",
  strike_zone: "bowling",
  penalty: "penalty",
  cricket: "cricket",
  galaxy_blitz: "galaxy",
  turbo_rush: "turbo",
} as const;
export type OriginalGame = keyof typeof SCREENS;
export const RULES: Record<OriginalGame, string> = {
  basketball: "10 shots each · Same hoops",
  bullseye: "Alternate throws · 5 darts each",
  strike_zone: "Alternate frames · 10 frames each",
  penalty: "Take turns in goal · 5 kicks each",
  cricket: "Bat and bowl · 1 over each",
  galaxy_blitz: "90 seconds · Highest score wins",
  turbo_rush: "Same road · 90 seconds · Highest score wins",
};
export type Play = { seat: number; data: number[] };
export type ArenaDuel = {
  seat: 0 | 1;
  room: string;
  live: boolean;
  pauseState: SharedPause | null;
  events: Play[];
  play: (data: number[]) => void;
  progress: (score: number, done: boolean) => void;
  ready: () => void;
  race?: Race;
};
/** Live positions in a race, updated outside React so they do not re-render the app. */
export type Race = {
  /** Set by the game: this player's car right now, sent with every poll. */
  pose: (() => CarPose) | null;
  rival: RivalTrack;
  /** Seconds since GO on the match clock. */
  clock: () => number | null;
};
export function useDuel(game: OriginalGame) {
  const ownsOnline = useGameSessionOwnsOnline();
  const queues = useQueues();
  return ownsOnline ? queues.find((q) => q.game === game)?.online ?? null : null;
}
export function originalGame(screen: string) {
  return (Object.keys(SCREENS) as OriginalGame[]).find(
    (game) => SCREENS[game] === screen,
  );
}

// A separate stream per room and simulation. Visual effects never consume it.
export function roomRandom(room: string) {
  let seed = 2166136261;
  for (let i = 0; i < room.length; i++)
    seed = Math.imul(seed ^ room.charCodeAt(i), 16777619);
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
