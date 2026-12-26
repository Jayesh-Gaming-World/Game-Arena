// Decides when a newly matched Hyper Puck Online 1v1 match should pull the player
// straight into the live match screen. Pure TypeScript so node --test can cover it.
import type { OnlinePhase } from "./onlineStore";

export type AutoEnterSession = { phase: OnlinePhase; matchId: string };

/**
 * Returns true exactly once per live match id: the first time the session shows that match
 * as found or playing, whether the player got there from "queued" or straight from "idle"
 * (the second player, whose join response is already "matched"). Once a match id has been
 * entered, later updates for the same match (or coming back after Leave Match) never
 * pull the player back in.
 */
export function shouldAutoEnter(session: AutoEnterSession, lastEnteredMatchId: string): boolean {
  if (!session.matchId) return false;
  if (session.phase !== "found" && session.phase !== "playing") return false;
  return session.matchId !== lastEnteredMatchId;
}

/**
 * True when a finished or abandoned online match is still on the table and the session is back
 * to the queue. The start card only shows over a "ready" table, so without a reset "Find New
 * Match" left an empty rink with no queue card and no way to cancel.
 */
export function shouldResetTable(mode: "ai" | "online", phase: OnlinePhase, tablePhase: string): boolean {
  return mode === "online" && (phase === "idle" || phase === "searching") && tablePhase !== "ready";
}

// Which match the app-wide "Match Found!" banner already announced, so the Hyper Puck screen
// does not stack its own banner under it.
let overlayMatchId = "";

/** The app-wide banner is only for players who are not already looking at Hyper Puck. */
export function announceFromOverlay(matchId: string, inHyperPuck: boolean): boolean {
  if (inHyperPuck) return false;
  overlayMatchId = matchId;
  return true;
}

export function announcedByOverlay(matchId: string): boolean {
  return Boolean(matchId) && matchId === overlayMatchId;
}
