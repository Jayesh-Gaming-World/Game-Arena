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
