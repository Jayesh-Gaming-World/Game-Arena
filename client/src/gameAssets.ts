// Essential assets block play. Deferred models begin after the first playable frame.
// tools/loading-gate.test.mjs fails if a game gains a model that is not listed here.

export type GateGame =
  | "basketball"
  | "bullseye"
  | "galaxy"
  | "turbo"
  | "bowling"
  | "cricket"
  | "penalty"
  | "hyperpuck"
  | "hyperpuckv2"
  | "pool"
  | "spin"
  | "arrow"
  | "golf"
  | "sunken"
  | "ember"
  | "skybound"
  | "archive";

type GameAssets = {
  title: string;
  models: number[];
  /** SVG games report readiness after the setup view mounts, without a GL canvas. */
  svg?: boolean;
  /** Requested by the stage after its first playable frame. */
  deferred?: number[];
  /** Textures that load outside the model files. */
  extras?: () => Promise<unknown>[];
  /** Cricket opens on a match setup panel; its 3D stage only mounts once a match starts. */
  sceneOnDemand?: boolean;
};

export const GAME_ASSETS: Record<GateGame, GameAssets> = {
  basketball: {
    title: "Fast Hoops",
    models: [
      require("../assets/models/ball.glb") as number,
      require("../assets/models/court.glb") as number,
      require("../assets/models/hoop.glb") as number,
      require("../assets/models/backboard.glb") as number,
      require("../assets/models/scoreboard.glb") as number,
      require("../assets/models/spectator.glb") as number,
      require("../assets/models/spotlight.glb") as number,
      require("../assets/models/truss.glb") as number,
    ],
  },
  bullseye: {
    title: "Bullseye",
    models: [
      require("../assets/models/bullseye-scene.glb") as number,
      require("../assets/models/bullseye-dart.glb") as number,
      require("../assets/models/bullseye-arm.glb") as number,
    ],
  },
  galaxy: {
    title: "Galaxy Blitz",
    deferred: [require("../assets/models/galaxy-boss.glb") as number],
    models: [
      require("../assets/models/galaxy-player.glb") as number,
      require("../assets/models/galaxy-drone.glb") as number,
      require("../assets/models/galaxy-asteroids.glb") as number,
    ],
    extras: () => [import("./GalaxyWorld").then(world => world.loadSpaceBackground())],
  },
  turbo: {
    title: "Turbo Rush",
    models: [
      require("../assets/models/turbo-car.glb") as number,
      require("../assets/models/turbo-traffic.glb") as number,
      require("../assets/models/turbo-scenery.glb") as number,
    ],
  },
  bowling: {
    title: "Strike Zone",
    deferred: [require("../assets/models/strike-zone-alley.glb") as number],
    models: [
      require("../assets/models/strike-zone-pin.glb") as number,
      require("../assets/models/strike-zone-ball.glb") as number,
    ],
  },
  cricket: {
    title: "Cricket Smash",
    models: [
      require("../assets/models/cricket-bat.glb") as number,
      require("../assets/models/cricket-ball.glb") as number,
      require("../assets/models/cricket-wicket.glb") as number,
      require("../assets/models/cricket-floodlight.glb") as number,
      require("../assets/models/cricket-rope.glb") as number,
      require("../assets/models/cricket-player.glb") as number,
    ],
    extras: () => [import("./cricket/useCricketTexture").then(textures => textures.loadCricketTextures())],
    sceneOnDemand: true,
  },
  penalty: {
    title: "Penalty Kings",
    models: [
      require("../assets/models/penalty-goal.glb") as number,
      require("../assets/models/penalty-ball.glb") as number,
      require("../assets/models/penalty-players.glb") as number,
      require("../assets/models/penalty-stadium.glb") as number,
    ],
  },
  hyperpuck: {
    title: "Hyper Puck",
    models: [
      require("../assets/models/hyper-puck-table.glb") as number,
      require("../assets/models/hyper-puck-mallet.glb") as number,
      require("../assets/models/hyper-puck-puck.glb") as number,
      require("../assets/models/hyper-puck-arch.glb") as number,
    ],
  },
  // Plain 2D canvas: nothing to download before the first frame.
  hyperpuckv2: { title: "Hyper Puck V2", models: [], svg: true },
  pool: { title: "Pool Masters", models: [], svg: true },
  spin: { title: "Spin Clash", models: [], svg: true },
  arrow: { title: "Arrow Legends", models: [], svg: true },
  golf: { title: "Mini Golf Paradise", models: [], svg: true },
  sunken: { title: "Sunken Signal", models: [], svg: true },
  ember: { title: "Ember Circuit", models: [], svg: true },
  skybound: { title: "Skybound Courier", models: [], svg: true },
  archive: { title: "Echoes of the Archive", models: [], svg: true },
};
