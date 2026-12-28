// A conductor is a four-bit mask (N, E, S, W), rotated clockwise by one button press.
export const N = 1, E = 2, S = 4, W = 8;
const directions = [
  { port: N, opposite: S, dx: 0, dy: -1, label: "north" },
  { port: E, opposite: W, dx: 1, dy: 0, label: "east" },
  { port: S, opposite: N, dx: 0, dy: 1, label: "south" },
  { port: W, opposite: E, dx: -1, dy: 0, label: "west" },
] as const;
export function rotate(mask: number) {
  return ((mask << 1) | (mask >> 3)) & 15;
}
export function portNames(mask: number) {
  return directions.filter(d => mask & d.port).map(d => d.label).join(", ");
}
export type CircuitLevel = Readonly<{
  size: number;
  source: number;
  districts: readonly number[];
  initial: readonly number[];
  solution: readonly number[];
  budget: number;
}>;

// Each chapter has a sculpted network of connected routes, not a randomly generated
// puzzle. Paths may cross/merge to make splitters and loops. Scrambles are explicit.
function authored(
  size: number, paths: number[][], districts: number[], scramble: [number, number][], slack: number,
): CircuitLevel {
  const solution = Array<number>(size * size).fill(0);
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const dx = b % size - a % size, dy = Math.floor(b / size) - Math.floor(a / size);
      const step = directions.find(d => d.dx === dx && d.dy === dy);
      if (!step) throw new Error("Non-adjacent circuit route");
      solution[a] |= step.port;
      solution[b] |= step.opposite;
    }
  }
  const source = paths[0][0];
  const initial = [...solution];
  for (const [tile, turns] of scramble) {
    if (tile === source || districts.includes(tile) || !solution[tile] || solution[tile] === 15) throw new Error("Cannot scramble a fixed terminal");
    for (let i = 0; i < turns; i++) initial[tile] = rotate(initial[tile]);
  }
  // Compute the actual shortest clockwise solution (straight conductors have two
  // unique rotations); leave ample room to experiment before a fuse fails.
  const required = solution.reduce((sum, mask, tile) => {
    let rotated = initial[tile], turns = 0;
    while (rotated !== mask && turns < 4) { rotated = rotate(rotated); turns++; }
    return sum + turns;
  }, 0);
  return { size, districts, source, initial, solution, budget: required + slack };
}
export const CIRCUITS = [
  // A single feeder to the harbor beacon: 6 deliberate turns.
  authored(4, [[4, 5, 6, 10, 11]], [11], [[5, 1], [6, 1], [10, 2]], 8),
  // Two spurs meet at a T-junction; power both ends.
  authored(4, [[8, 9, 5, 6, 7], [8, 9, 13, 14, 15]], [7, 15],
    [[9, 1], [5, 2], [6, 1], [13, 1], [14, 1]], 12),
  // Three districts share the central locked four-way junction.
  authored(5, [[10, 11, 12, 13, 14], [10, 11, 12, 7, 6, 1], [10, 11, 12, 17, 18, 23]], [1, 14, 23],
    [[11, 1], [13, 1], [7, 1], [6, 2], [17, 2], [18, 1]], 14),
  // Four branches make a more intricate network with several splitters.
  authored(5, [[20, 21, 16, 11, 12, 7, 2], [20, 21, 16, 11, 10, 5, 0],
    [20, 21, 16, 11, 12, 13, 14], [20, 21, 16, 17, 18, 23, 24]], [0, 2, 14, 24],
    [[21, 1], [16, 2], [11, 1], [12, 1], [7, 1], [10, 2], [5, 1], [13, 1], [17, 1], [18, 2], [23, 1]], 18),
  // Two loops and five districts around the city core.
  authored(5, [[22, 17, 12, 7, 6, 5, 0], [22, 17, 12, 7, 8, 9, 4], [22, 17, 12, 11, 6],
    [22, 17, 12, 11, 16, 15, 20], [22, 17, 12, 13, 18, 19, 24], [22, 17, 18, 13, 14]], [0, 4, 14, 20, 24],
    [[17, 1], [7, 1], [6, 2], [5, 3], [8, 1], [9, 1], [11, 2], [16, 1],
      [15, 3], [13, 1], [18, 1], [19, 1]], 20),
] as const;

export type CircuitAnalysis = { powered: Set<number>; poweredDistricts: number; openPorts: number; complete: boolean };

export function analyzeCircuit(level: CircuitLevel, masks: readonly number[]): CircuitAnalysis {
  const powered = new Set<number>([level.source]);
  const queue = [level.source];
  let openPorts = 0;
  const neighbor = (tile: number, dx: number, dy: number) => {
    const x = tile % level.size + dx, y = Math.floor(tile / level.size) + dy;
    return x < 0 || x >= level.size || y < 0 || y >= level.size ? -1 : y * level.size + x;
  };
  // Only reciprocal ports actually carry a signal; no wrapping across outer rows.
  for (let i = 0; i < queue.length; i++) {
    const tile = queue[i];
    for (const d of directions) {
      if (!(masks[tile] & d.port)) continue;
      const to = neighbor(tile, d.dx, d.dy);
      if (to >= 0 && (masks[to] & d.opposite) && !powered.has(to)) {
        powered.add(to);
        queue.push(to);
      }
    }
  }
  let conductors = 0;
  for (let tile = 0; tile < masks.length; tile++) {
    if (masks[tile]) conductors++;
    for (const d of directions) {
      if (!(masks[tile] & d.port)) continue;
      const to = neighbor(tile, d.dx, d.dy);
      if (to < 0 || !(masks[to] & d.opposite)) openPorts++;
    }
  }
  const poweredDistricts = level.districts.filter(tile => powered.has(tile)).length;
  const complete = poweredDistricts === level.districts.length && powered.size === conductors && openPorts === 0;
  return { powered, poweredDistricts, openPorts, complete };
}
export type CircuitStatus = "playing" | "won" | "lost";
export type CircuitState = { masks: readonly number[]; moves: number; status: CircuitStatus };

export function startCircuit(level: CircuitLevel): CircuitState {
  return { masks: [...level.initial], moves: 0, status: "playing" };
}
export function isRotatable(level: CircuitLevel, tile: number): boolean {
  return Number.isInteger(tile) && tile >= 0 && tile < level.size * level.size &&
    !!level.initial[tile] && level.initial[tile] !== 15 &&
    tile !== level.source && !level.districts.includes(tile);
}
export function rotateTile(level: CircuitLevel, state: CircuitState, tile: number): CircuitState {
  if (state.status !== "playing" || !isRotatable(level, tile)) return state;
  const masks = [...state.masks];
  masks[tile] = rotate(masks[tile]);
  const moves = state.moves + 1;
  // A correct final turn succeeds even if it consumes the last available move.
  const status = analyzeCircuit(level, masks).complete ? "won" : moves >= level.budget ? "lost" : "playing";
  return { masks, moves, status };
}
