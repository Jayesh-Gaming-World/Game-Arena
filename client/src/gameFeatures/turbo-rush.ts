// turbo-rush player instructions and challenge event mapping. Keep game-specific presentation and progress here, not in App.
import type { Progress } from "../challengeQueue";

export const TURBO_HOW_TO = [
  "You race a red sports car along a coastal road at sunset. Press Start race, then wait for the countdown.",
  "The car speeds up by itself. Steer with the left and right arrow keys or A and D, or drag on the road. On a phone, use the arrow buttons.",
  "Hold Space, Up or W (or the Boost button) to use nitro. Boosting is faster and scores double for distance.",
  "Down, S or the Brake button slows you down.",
  "Refill nitro by catching the blue bottles, or by passing close to another car.",
  "Each near miss scores points, and several in a row build a combo of up to 5 times.",
  "Near misses in a row also build a streak. From 10 in a row every point is worth 1.1 times as much, from 25 it is 1.2 times and from 100 it is 1.5 times. A crash, or 10 seconds without a near miss, ends the streak.",
  "Every kilometre is a checkpoint worth 500 points. The road gets faster and busier as you go.",
  "Watch for blinking lights: some cars change lanes.",
  "Your car survives 2 crashes. The third crash ends the run.",
  "Solo Hardcore: switch it on before you start for one life and double points. The first crash ends the run.",
  "Press P to pause. The race also pauses when you open Challenges, How to play or Feedback.",
  "Online, you and your rival race the same road for 90 seconds. Their car is blue and you drive through each other. The highest score wins.",
  "Open Challenges to see today's Turbo Rush challenges, which earn Arena Currency (AC). They are separate from the other games' challenges.",
];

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
