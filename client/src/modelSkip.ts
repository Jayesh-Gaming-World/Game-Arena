// Which models Low Quality (Data Saver) mode never downloads. Kept free of imports so the loader,
// the loading gate and the tests all share one rule.

/** Models whose games already draw a lightweight procedural fallback while the model is missing. */
export const LOW_QUALITY_SKIPPED_MODELS: ReadonlySet<string> = new Set([
  // Penalty Kings: primitive goal, ball, players and stadium are drawn until the models load.
  "penalty-goal",
  "penalty-ball",
  "penalty-players",
  "penalty-stadium",
  // Strike Zone: lathe-turned pins and the procedural ball are drawn until the models load.
  "strike-zone-pin",
  "strike-zone-ball",
  // Strike Zone: bowling/LiteRoom draws the lanes, gutters and pin deck without the alley model.
  "strike-zone-alley",
  // Cricket Smash: a plain ring stands in for the rope; the floodlight towers are decoration.
  "cricket-rope",
  "cricket-floodlight",
  // Hyper Puck: the light arch over the far goal is decoration.
  "hyper-puck-arch",
  // Fast Hoops: "court" is deliberately NOT skipped. CourtWorld waits on Promise.all of
  // ball, court, hoop and backboard, so holding back court.glb would also hide the ball,
  // hoop and backboard.
  // Fast Hoops / Bullseye arena dressing: spotlights, trusses, crowd and scoreboard bodies are
  // optional decoration that simply stays hidden until loaded.
  "spotlight",
  "truss",
  "spectator",
  "scoreboard",
]);

/** True when this model will not download in the given mode, so nothing should wait for it. */
export function isModelSkipped(name: string, lowQuality: boolean): boolean {
  return lowQuality && LOW_QUALITY_SKIPPED_MODELS.has(name);
}
