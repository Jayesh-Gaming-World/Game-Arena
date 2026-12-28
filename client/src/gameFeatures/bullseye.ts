// bullseye player instructions and challenge event mapping. Keep game-specific presentation and progress here, not in App.
import type { Progress } from "../challengeQueue";

export const BULLSEYE_HOW_TO = [
  "You throw darts in 3D from a first-person view, with an overhand throw.",
  "Tap the board to throw, or move the mouse to aim. Your hand sways a little, and a red laser runs from the dart to the spot you are aiming at. The mouse cursor is hidden while it is over the play area.",
  "Throw with the Throw dart button, the Space bar, or by clicking the board.",
  "After each throw, the camera follows the dart and zooms in on where it lands.",
  "A dart that misses the board hits the wall or cabinet and falls to the floor.",
  "A bullseye makes the dart's fins come off like rocket stages separating, then they flutter down to the floor like flower petals. The camera stays zoomed in so you can watch it slowly.",
  "There are no doubles or triples. Every segment scores its face value.",
  "The bullseye is worth 50. The outer bull around it is worth only 7, so going for the bullseye is a gamble.",
  "You get 5 darts per game. The goal is the highest total score.",
  "Open Challenges to see today's Bullseye challenges, which earn Arena Currency (AC). They are separate from the Fast Hoops challenges.",
];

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
