import type { Progress } from "../challengeQueue";

/** Convert a game callback into the persisted challenge-protocol event. */
export function galaxyProgress(report: { kills: number; bosses: number; gameFinished: boolean; score: number }, eventId: string): Extract<Progress, { game: "galaxy" }> {
  return {
    game: "galaxy",
    data: {
      event_id: eventId,
      kills: report.kills,
      bosses: report.bosses,
      game_finished: report.gameFinished,
      game_score: report.score,
    },
  };
}
