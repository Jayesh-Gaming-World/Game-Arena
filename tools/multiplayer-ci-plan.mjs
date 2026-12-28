// The full browser run is the source of truth, including every legacy viewport.
// CI may partition these cases across isolated preview servers; local no-flags
// runs retain the original case order and full coverage.
export const MULTIPLAYER_CASES = [
  { id: "queue-desktop", kind: "queue", args: [1280, 800], group: "interactions" },
  { id: "queue-phone", kind: "queue", args: [390, 844], group: "interactions" },
  { id: "pause-pool", kind: "pause", args: ["pool-masters", "Pool Masters", true], group: "interactions" },
  { id: "pause-arrow", kind: "pause", args: ["arrow-legends", "Arrow Legends", false], group: "interactions" },
  ...["pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise"].map(slug =>
    ({ id: "club-layout-" + slug, kind: "club-layout", args: [slug], group: "layouts" })),
  ...Object.entries({
    basketball: "#game-frame-basketball #game-body > :first-child",
    bullseye: "#bullseye-stage",
    "galaxy-blitz": "#galaxy-stage",
    "turbo-rush": "#turbo-stage",
    "penalty-kings": "#penalty-stage",
    "strike-zone": "#bowling-stage",
    "cricket-smash": "#cricket-ground",
    "hyper-puck": "#hyperpuck-stage",
  }).map(([slug, selector]) =>
    ({ id: "stage-layout-" + slug, kind: "stage-layout", args: [slug, selector], group: "layouts" })),
  { id: "play-landscape", kind: "play", args: [844, 390, false], group: "interactions" },
  { id: "play-short", kind: "play", args: [568, 320, true], group: "interactions" },
];

// Reject unknown or multiple flags instead of silently running zero cases.
export function selectMultiplayerCases(args = []) {
  if (args.length === 0) return MULTIPLAYER_CASES;
  if (args.length !== 1) throw new Error("Select only one multiplayer group");
  const [flag] = args;
  if (flag === "--queue-reload") return MULTIPLAYER_CASES.filter(test => test.kind === "queue");
  if (flag === "--shared-pause") return MULTIPLAYER_CASES.filter(test => test.kind === "pause");
  if (flag === "--ci-group=layouts" || flag === "--ci-group=interactions") {
    const group = flag.slice("--ci-group=".length);
    return MULTIPLAYER_CASES.filter(test => test.group === group);
  }
  throw new Error("Unknown multiplayer group: " + flag);
}
