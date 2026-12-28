// galaxy player instructions and challenge event mapping. Keep game-specific presentation and progress here, not in App.
import type { Progress } from "../challengeQueue";

export const GALAXY_HOW_TO = [
  "You fly a starfighter and blast asteroids and alien fighters as they come at you. Press Launch to start.",
  "Fly with the mouse, or with the arrow keys or WASD. On a phone, drag your finger and the ship flies just above it.",
  "Hold the mouse button or Space to fire. On a phone, the ship fires while you touch the screen.",
  "Big asteroids split into two smaller ones.",
  "Alien fighters weave from side to side and shoot at you.",
  "Every third wave brings a mothership with a health bar. Keep hitting it while you dodge its volleys.",
  "Your hull takes 3 hits. After a hit, the ship blinks and is safe for a moment.",
  "Solo Hardcore: switch it on before you launch for one life and double points. One hit ends the run, and no repairs or shields drop.",
  "Catch the glowing power-ups: W is wide shot, R is rapid fire, S is a shield that absorbs one hit, and + repairs your hull.",
  "Small and large asteroids score 20 to 60, fighters 100, the mothership 1500, and clearing a wave earns a bonus.",
  "Press P to pause. The game also pauses when you open Challenges, How to play or Feedback.",
  "Open Challenges to see today's Galaxy Blitz challenges, which earn Arena Currency (AC). They are separate from the other games' challenges.",
];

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
