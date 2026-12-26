/**
 * Club score-duel HUD text beside the player's points (Arrow Legends, Mini Golf).
 * While the duel is live it counts down the remaining seconds; once the duel has
 * ended the countdown is meaningless, so the result reads "Final" instead.
 */
export function rivalClock(rival: number, seconds: number, ended: boolean) {
  return (
    "Rival " +
    rival +
    "  ·  " +
    (ended ? "Final" : Math.max(0, Math.ceil(seconds)) + "s")
  );
}
