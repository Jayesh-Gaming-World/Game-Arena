import type { Progress } from "../challengeQueue";

/** Convert a game callback into the persisted challenge-protocol event. */
export function turboProgress(report: { distance: number; nearMisses: number; gameFinished: boolean; score: number }, eventId: string): Extract<Progress, { game: "turbo" }> {
  return {
    game: "turbo",
    data: {
      event_id: eventId,
      distance: report.distance,
      near_misses: report.nearMisses,
      game_finished: report.gameFinished,
      game_score: report.score,
    },
  };
}
