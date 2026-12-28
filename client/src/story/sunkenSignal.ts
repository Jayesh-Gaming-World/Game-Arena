export const directions = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] } as const;
export type Direction = keyof typeof directions;
const currents: Readonly<Record<string, Direction>> = { '^': 'up', '>': 'right', v: 'down', '<': 'left' };
export type Dive = Readonly<{ title: string; briefing: string; objective: string; success: string; rows: readonly string[]; oxygen: number; location: string; depth: number }>;

// Fixed maps: S = launch, E = extraction, B = beacon, O = one-use air cache,
// # = reef/wreckage, and ^ > v < = currents (one free drift per entered square).
export const dives: readonly Dive[] = [
  { title: 'The first ping', location: 'Coral Shelf', depth: 42, oxygen: 14,
    briefing: 'A distress call from the research vessel Meridian breaks the radio silence. Pilot Nia launches the Lantern sub to recover the source.',
    objective: 'Recover the beacon and reach the extraction buoy before your air runs out.',
    success: 'The beacon carries a message from Meridian’s crew: they have taken shelter inside the undersea observatory.',
    rows: ['S..B..', '.##...', '...#..', '...#..', '.##...', '.....E'] },
  { title: 'Into the wreckage', location: 'Meridian Field', depth: 96, oxygen: 20,
    briefing: 'The vessel’s scattered cargo hides two navigation transmitters. Without their coordinates, the observatory is impossible to locate.',
    objective: 'Navigate the narrow passages, recover both transmitters and extract.',
    success: 'Together the transmitters reveal a route across the deep current. The crew are alive, but their power is fading.',
    rows: ['S.#..B', '..#.#.', '..#...', '..###.', 'B.....', '##..#E'] },
  { title: 'The drifting trench', location: 'Blueglass Trench', depth: 178, oxygen: 19,
    briefing: 'The Lantern descends into fast-moving tidal channels. Nia spots two relay buoys caught against the rock.',
    objective: 'Use currents for free movement, retrieve both relays and reach extraction.',
    success: 'The relays power Nia’s transmitter. The observatory answers: its emergency door is sealed, and three override keys must be retrieved.',
    rows: ['S>..#B', '.##v#.', '...>..', '.#.##.', 'B..^..', '.#...E'] },
  { title: 'The emergency cache', location: 'Blackwater Station', depth: 256, oxygen: 15,
    briefing: 'A forgotten supply station offers one emergency oxygen refill. The observatory’s three override keys are scattered nearby.',
    objective: 'Recover all three keys. Use the one-use oxygen cache at the right moment.',
    success: 'The emergency door opens. Meridian’s crew boards a rescue capsule—but the elevator needs three more signal relays to reach the surface.',
    rows: ['S..#B.', '.##.#.', 'B.v.O.', '##..v#', '...#..', '.B...E'] },
  { title: 'The last light', location: 'Observatory Abyss', depth: 332, oxygen: 10,
    briefing: 'With the last rescue capsule waiting at the extraction dock, Nia enters the deepest passage. Three relays will guide everyone home.',
    objective: 'Collect all three relays, manage your single oxygen refill and guide the capsule to extraction.',
    success: 'Every relay shines. The capsule rises, the crew make contact with the surface, and the Lantern follows them home.',
    rows: ['S>B#..', '##v#.B', '....>.', '.##.#.', 'B..O#v', '.#...E'] },
];
export type Point = Readonly<{ x: number; y: number }>;
export type DiveState = Readonly<{ position: Point; oxygen: number; beacons: readonly string[]; airUsed: boolean; turns: number; outcome: 'playing' | 'won' | 'lost'; message: string }>;
export const positionKey = (p: Point) => `${p.x},${p.y}`;
export const tileAt = (dive: Dive, p: Point) => dive.rows[p.y]?.[p.x];
export const beaconCount = (dive: Dive) => dive.rows.join('').split('B').length - 1;
export const arrowFor = (tile: string | undefined) => tile === '^' ? '↑' : tile === '>' ? '→' : tile === 'v' ? '↓' : tile === '<' ? '←' : null;

export function beginDive(dive: Dive): DiveState {
  const y = dive.rows.findIndex(row => row.includes('S'));
  return { position: { x: dive.rows[y].indexOf('S'), y }, oxygen: dive.oxygen, beacons: [], airUsed: false, turns: 0, outcome: 'playing', message: 'Collect every amber beacon before surfacing.' };
}
function shift(p: Point, direction: Direction): Point {
  const [dx, dy] = directions[direction];
  return { x: p.x + dx, y: p.y + dy };
}
export function canEnter(dive: Dive, position: Point, direction: Direction): boolean {
  const tile = tileAt(dive, shift(position, direction));
  return tile !== undefined && tile !== '#';
}

export function diveMove(dive: Dive, state: DiveState, direction: Direction): DiveState {
  if (state.outcome !== 'playing' || !canEnter(dive, state.position, direction)) return state;
  let position = shift(state.position, direction);
  let oxygen = state.oxygen - 1;
  let beacons = [...state.beacons];
  let airUsed = state.airUsed;
  const messages: string[] = [];
  const current = currents[tileAt(dive, position) ?? ''];
  if (current && canEnter(dive, position, current)) {
    position = shift(position, current);
    messages.push('Tidal current carried you one extra square.');
  } else if (current) messages.push('The reef stopped the current.');
  const tile = tileAt(dive, position);
  if (tile === 'B' && !beacons.includes(positionKey(position))) {
    beacons = [...beacons, positionKey(position)].sort();
    messages.push('Beacon recovered!');
  }
  if (tile === 'O' && !airUsed) {
    oxygen = dive.oxygen;
    airUsed = true;
    messages.push('Emergency oxygen restored. Cache depleted.');
  }
  const won = tile === 'E' && beacons.length === beaconCount(dive);
  if (tile === 'E' && !won) messages.push('Extraction locked: more beacons needed.');
  // Reaching extraction with the last unit of air still succeeds. A cache can
  // also restore air on the last move; it can only do so once per attempt.
  const outcome = won ? 'won' : oxygen <= 0 ? 'lost' : 'playing';
  return { position, oxygen: Math.max(0, oxygen), beacons, airUsed, turns: state.turns + 1, outcome,
    message: won ? 'Extraction secured. Everyone accounted for.' : outcome === 'lost' ? 'Oxygen depleted. The Lantern must return to the last checkpoint.' : messages.join(' ') || 'Keep listening for the distress signal.' };
}
