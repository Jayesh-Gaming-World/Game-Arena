import type { Progress } from "../challengeQueue";

/** Convert a game callback into the persisted challenge-protocol event. */
export function bowlingProgress(report: { pins: number; strikes: number; spares: number; gameFinished: boolean; score: number }, eventId: string): Extract<Progress, { game: "bowling" }> {
  return {
    game: "bowling",
    data: {
      event_id: eventId,
      pins: report.pins,
      strikes: report.strikes,
      spares: report.spares,
      game_finished: report.gameFinished,
      game_score: report.score,
    },
  };
}
