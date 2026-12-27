// Solo Hardcore Mode (feedback #134): one life, double points. Pure rules shared by every
// life-based game. Anything that grants a life (pickups, boosts) must go through gainLife,
// so a Hardcore run can never get one back. Online matches can never be Hardcore.

export const HARDCORE_MULTIPLIER = 2;
export const HARDCORE_LIVES = 1;
export const HARDCORE_LABEL = "Hardcore (1 Life · 2×)";
export const HARDCORE_BADGE = "HARDCORE 2×";
/** What a life-giving boost says during a Hardcore run. */
export const HARDCORE_LOCK = "Off in Hardcore";

/** Hardcore only applies to a Solo run that armed it before starting. */
export function hardcoreRun(armed: boolean, online: boolean): boolean {
  return armed && !online;
}

export function maxLives(normal: number, hardcore: boolean): number {
  return hardcore ? HARDCORE_LIVES : normal;
}

/** Lives after a pickup or boost. Never above the normal cap, and never any gain in Hardcore. */
export function gainLife(current: number, normal: number, hardcore: boolean, amount = 1): number {
  return hardcore ? current : Math.min(normal, current + amount);
}

/** Points actually awarded for a gain of this size. */
export function points(base: number, hardcore: boolean): number {
  return hardcore ? base * HARDCORE_MULTIPLIER : base;
}
