// strike-zone player instructions and challenge event mapping. Keep game-specific presentation and progress here, not in App.
import type { Progress } from "../challengeQueue";

export const BOWLING_HOW_TO = [
  "Set your starting position, aim and hook. The dots show the ball's path, and a red dot means gutter risk.",
  "Power changes the speed and impact.",
  "Use the left and right arrow keys to aim and Space to roll, or tap the controls.",
  "A strike (X) adds your next two rolls. A spare (/) adds your next roll. The 10th frame awards bonus throws.",
  "Two players share the device and take turns after each frame.",
  "Live camera views switch during the roll. Classic follows the ball and swings right during a replay. Follow, Rail, Above, Pins and Fixed stay on one view.",
  "When a game ends, Player 1's score is saved to the Strike Zone leaderboard.",
  "Open Challenges to see today's Strike Zone challenges, which earn Arena Currency (AC). Player 1's rolls count.",
];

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
