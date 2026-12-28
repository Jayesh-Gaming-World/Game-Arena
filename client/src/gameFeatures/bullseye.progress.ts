import type { Progress } from "../challengeQueue";

/** Convert a game callback into the persisted challenge-protocol event. */
export function bullseyeProgress(dart: { score: number; label: string }, gameFinished: boolean, gameScore: number, eventId: string): Extract<Progress, { game: "bullseye" }> {
  return {
    game: "bullseye",
    data: {
      event_id: eventId,
      score: dart.score,
      bullseye: dart.label === "Bullseye",
      game_finished: gameFinished,
      game_score: gameScore,
    },
  };
}
