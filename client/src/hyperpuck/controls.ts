// Hyper Puck steering: last input wins between the pointer (mouse/trackpad/touch) and the
// keyboard (arrows/WASD), plus local-mallet reconciliation for online play.
// Pure TypeScript so node --test can exercise it.

export type SteerMode = "pointer" | "keys";

export type Steer = {
  mode: SteerMode;
  /** Last pointer position in CSS pixels, used to ignore trackpad jitter while on the keyboard. */
  px: number | null;
  py: number | null;
  /** Set when the keyboard takes over; the next pointer sample becomes the jitter anchor. */
  reanchor: boolean;
};

/** Pointer travel (CSS px) needed before the pointer takes steering back from the keyboard. */
export const POINTER_TAKEOVER_PX = 4;

export function newSteer(): Steer {
  return { mode: "pointer", px: null, py: null, reanchor: false };
}

/** A movement key went down: keyboard steers, and the stale pointer target is dropped. */
export function steerKeyDown(steer: Steer, input: { target: unknown }): void {
  steer.mode = "keys";
  steer.reanchor = true;
  input.target = null;
}

/**
 * Pointer moved to (px, py) in CSS pixels. Returns true when the pointer should steer.
 * While the keyboard steers, tiny trackpad jitter (< POINTER_TAKEOVER_PX) is ignored.
 */
export function steerPointer(steer: Steer, px: number, py: number): boolean {
  if (steer.mode === "keys") {
    if (steer.reanchor || steer.px === null || steer.py === null) {
      steer.px = px;
      steer.py = py;
      steer.reanchor = false;
      return false;
    }
    if (Math.hypot(px - steer.px, py - steer.py) < POINTER_TAKEOVER_PX) return false;
    steer.mode = "pointer";
  }
  steer.px = px;
  steer.py = py;
  return true;
}

/** Keys that actually steer: held keys are ignored once the pointer has taken over. */
export function activeKeys(steer: Steer, keys: { x: number; z: number }): { x: number; z: number } {
  return steer.mode === "keys" ? keys : { x: 0, z: 0 };
}

/**
 * Online: where to draw the local player's mallet.
 * The local prediction follows the player's own input immediately. Server positions arrive
 * delayed (HTTP polling on Vercel can be 100-300 ms behind), so during play they never move
 * the local mallet: pulling toward a stale position is what made it snap back and forth.
 * During the countdown/faceoff the mallet barely moves and the server may push it off the
 * puck, so ease toward the server there (and snap only on a genuine reset teleport).
 */
export function reconcileLocalMallet(
  predicted: { x: number; z: number },
  server: { x: number; z: number },
  phase: string,
): { x: number; z: number } {
  // The local mallet is always driven by the player's own input. Any pull toward a delayed
  // server position (even the gentle faceoff ease) fights the pointer and makes the handle
  // vibrate, so the server never moves it. Server push-outs off the puck are shown by
  // separating the puck visually instead.
  void server;
  void phase;
  return predicted;
  const gap = Math.hypot(server.x - predicted.x, server.z - predicted.z);
  if (gap > 1.2) return { x: server.x, z: server.z };
  return { x: predicted.x + (server.x - predicted.x) * 0.15, z: predicted.z + (server.z - predicted.z) * 0.15 };
}

/**
 * Which end of the table a goal went into, in the game's own coordinates. Seat 1 and vs AI
 * score into -z; online seat 2 (mirrored view) scores into +z.
 */
export function goalEndZ(mine: boolean, mirror: boolean | undefined, halfZ: number): number {
  return mine !== Boolean(mirror) ? -halfZ : halfZ;
}
