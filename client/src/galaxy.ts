// Galaxy Blitz rules. Pure game logic on a flat field: x is left and right, z is depth
// (negative is far away, where enemies come from). The 3D view only draws this state.

import { gainLife, maxLives, points } from "./hardcore.ts";

export const SHIP_X = 7.2;
export const SHIP_MIN_Z = -1.5;
export const SHIP_MAX_Z = 4.4;
export const MAX_HULL = 3;
export const BOSS_EVERY = 3;
const SPAWN_Z = -13.5;
const EXIT_Z = 7.5;
const SHIP_RADIUS = 0.55;

export type PowerKind = "spread" | "rapid" | "shield" | "repair";
export type Phase = "ready" | "playing" | "over";

export type Shot = { id: number; x: number; z: number; vx: number; vz: number };
export type Rock = { id: number; x: number; z: number; vx: number; vz: number; size: 0 | 1 | 2; hp: number; variant: number; spin: number; flash: number };
export type Drone = { id: number; x: number; z: number; baseX: number; holdZ: number; age: number; hp: number; cooldown: number; flash: number };
export type Boss = { id: number; x: number; z: number; hp: number; maxHp: number; age: number; cooldown: number; volley: number; flash: number };
export type Power = { id: number; x: number; z: number; kind: PowerKind; age: number };

export type GameEvent =
  | { type: "explode"; x: number; z: number; size: number; color: "fire" | "rock" | "magenta" }
  | { type: "spark"; x: number; z: number }
  | { type: "damage"; x: number; z: number }
  | { type: "pickup"; x: number; z: number; kind: PowerKind }
  | { type: "wave"; wave: number; boss: boolean }
  | { type: "clear"; wave: number }
  | { type: "over" };

export type Input = {
  /** Where the pointer wants the ship, or null when steering with the keyboard. */
  target: { x: number; z: number } | null;
  moveX: number;
  moveZ: number;
  firing: boolean;
};

export type Game = {
  // Combat outcomes must never consume the next wave's random draws.
  random?: { wave: () => number; drops: () => number; fragments: () => number; fire: () => number };
  phase: Phase;
  /** Solo Hardcore Mode: one hit ends the run and every point counts twice. */
  hardcore: boolean;
  time: number;
  score: number;
  wave: number;
  hull: number;
  kills: number;
  bosses: number;
  ship: { x: number; z: number; bank: number; safe: number };
  power: { spread: number; rapid: number; shield: number };
  shots: Shot[];
  enemyShots: Shot[];
  rocks: Rock[];
  drones: Drone[];
  boss: Boss | null;
  powers: Power[];
  queue: ("rock" | "big" | "drone" | "boss")[];
  spawnIn: number;
  fireIn: number;
  nextWaveIn: number;
  nextId: number;
  events: GameEvent[];
};

export function newGame(): Game {
  return {
    phase: "ready",
    hardcore: false,
    time: 0,
    score: 0,
    wave: 0,
    hull: MAX_HULL,
    kills: 0,
    bosses: 0,
    ship: { x: 0, z: 3.2, bank: 0, safe: 0 },
    power: { spread: 0, rapid: 0, shield: 0 },
    shots: [],
    enemyShots: [],
    rocks: [],
    drones: [],
    boss: null,
    powers: [],
    queue: [],
    spawnIn: 0,
    fireIn: 0,
    nextWaveIn: 0,
    nextId: 1,
    events: [],
  };
}

export function launch(game: Game, random?: Game["random"], hardcore = false): void {
  Object.assign(game, newGame(), { phase: "playing" as Phase, nextId: game.nextId, random, hardcore, hull: maxLives(MAX_HULL, hardcore) });
  startWave(game, 1);
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function startWave(game: Game, wave: number) {
  game.wave = wave;
  const boss = wave % BOSS_EVERY === 0;
  const count = boss ? 6 + wave : 9 + wave * 3;
  const droneShare = Math.min(0.5, 0.2 + wave * 0.05);
  game.queue = Array.from({ length: count }, (_, index) => {
    if (wave === 1 && index < 3) return "rock";
    const roll = game.random?.wave() ?? Math.random();
    if (roll < droneShare) return "drone";
    return roll < droneShare + 0.3 ? "big" : "rock";
  });
  if (boss) game.queue.push("boss");
  game.spawnIn = 1.6;
  game.events.push({ type: "wave", wave, boss });
}

function spawn(game: Game, kind: Game["queue"][number]) {
  const random = game.random?.wave ?? Math.random;
  const id = game.nextId++;
  const x = (random() * 2 - 1) * SHIP_X;
  const pace = 1 + Math.min(0.8, (game.wave - 1) * 0.09);
  if (kind === "drone") {
    game.drones.push({ id, x, z: SPAWN_Z, baseX: x * 0.8, holdZ: -7 + random() * 4.5, age: random() * 6, hp: game.wave >= 5 ? 3 : 2, cooldown: 1.2 + random(), flash: 0 });
  } else if (kind === "boss") {
    const hp = 70 + (game.wave / BOSS_EVERY - 1) * 45;
    game.boss = { id, x: 0, z: SPAWN_Z - 2, hp, maxHp: hp, age: 0, cooldown: 2.4, volley: 0, flash: 0 };
  } else {
    const size = kind === "big" ? 2 : random() < 0.6 ? 1 : 0;
    game.rocks.push(rock(id, x, SPAWN_Z, (random() - 0.5) * 1.6, (2.1 + random() * 1.6) * pace, size, random));
  }
}

function rock(id: number, x: number, z: number, vx: number, vz: number, size: 0 | 1 | 2, random: () => number): Rock {
  return { id, x, z, vx, vz, size, hp: [1, 2, 4][size], variant: id % 3, spin: 0.4 + random() * 1.4, flash: 0 };
}

export const ROCK_RADIUS = [0.46, 0.74, 1.2] as const;

function near(ax: number, az: number, bx: number, bz: number, reach: number) {
  const dx = ax - bx;
  const dz = az - bz;
  return dx * dx + dz * dz < reach * reach;
}

function addShot(game: Game, list: Shot[], x: number, z: number, vx: number, vz: number) {
  list.push({ id: game.nextId++, x, z, vx, vz });
}

function fire(game: Game) {
  const { x, z } = game.ship;
  addShot(game, game.shots, x - 0.45, z - 0.6, 0, -22);
  addShot(game, game.shots, x + 0.45, z - 0.6, 0, -22);
  if (game.power.spread > 0) {
    addShot(game, game.shots, x - 0.7, z - 0.4, -5.5, -21);
    addShot(game, game.shots, x + 0.7, z - 0.4, 5.5, -21);
    addShot(game, game.shots, x, z - 1.1, 0, -22);
  }
}

function drop(game: Game, x: number, z: number, chance: number, only?: PowerKind) {
  const random = game.random?.drops ?? Math.random;
  if (random() >= chance) return;
  // Hardcore drops weapons only: no repairs, and no shield to soak the one hit.
  const kinds: PowerKind[] = game.hardcore ? ["spread", "rapid"] : game.hull < MAX_HULL ? ["spread", "rapid", "shield", "repair"] : ["spread", "rapid", "shield"];
  game.powers.push({ id: game.nextId++, x: clamp(x, -SHIP_X, SHIP_X), z, kind: only ?? kinds[Math.floor(random() * kinds.length)], age: 0 });
}

function breakRock(game: Game, target: Rock) {
  game.kills += 1;
  game.score += points([20, 40, 60][target.size], game.hardcore);
  game.events.push({ type: "explode", x: target.x, z: target.z, size: ROCK_RADIUS[target.size], color: "rock" });
  if (target.size === 2) {
    const random = game.random?.fragments ?? Math.random;
    for (const side of [-1, 1]) {
      game.rocks.push(rock(game.nextId++, target.x + side * 0.55, target.z, side * (1.3 + random()), target.vz * 1.1, 1, random));
    }
  }
  drop(game, target.x, target.z, target.size === 2 ? 0.14 : 0.025);
}

function hurt(game: Game) {
  const ship = game.ship;
  if (ship.safe > 0) return;
  if (game.power.shield > 0) {
    game.power.shield = 0;
    ship.safe = 1;
    game.events.push({ type: "spark", x: ship.x, z: ship.z });
    return;
  }
  game.hull -= 1;
  ship.safe = 1.8;
  game.power.spread = 0;
  game.power.rapid = 0;
  game.events.push({ type: "damage", x: ship.x, z: ship.z });
  if (game.hull <= 0) {
    game.phase = "over";
    game.events.push({ type: "explode", x: ship.x, z: ship.z, size: 1.8, color: "fire" }, { type: "over" });
  }
}

/** Player shots against everything that can be hit. Returns true when the shot is used up. */
function strike(game: Game, shot: Shot): boolean {
  const boss = game.boss;
  if (boss && boss.z > -10 && near(shot.x, shot.z * 1.5, boss.x, boss.z * 1.5, 2.3)) {
    boss.hp -= 1;
    boss.flash = 0.08;
    game.events.push({ type: "spark", x: shot.x, z: shot.z });
    if (boss.hp <= 0) {
      game.boss = null;
      game.bosses += 1;
      game.kills += 1;
      game.score += 1500;
      for (const [dx, dz, size] of [[0, 0, 2.8], [-1.8, 0.3, 1.5], [1.8, -0.2, 1.5], [0.4, 1.1, 1.1]]) {
        game.events.push({ type: "explode", x: boss.x + dx, z: boss.z + dz, size, color: "fire" });
      }
      game.enemyShots = [];
      drop(game, boss.x, boss.z, 1, game.hull < MAX_HULL ? "repair" : "spread");
    }
    return true;
  }
  const drone = game.drones.find((item) => near(shot.x, shot.z, item.x, item.z, 0.85));
  if (drone) {
    drone.hp -= 1;
    drone.flash = 0.1;
    game.events.push({ type: "spark", x: shot.x, z: shot.z });
    if (drone.hp <= 0) {
      game.drones.splice(game.drones.indexOf(drone), 1);
      game.kills += 1;
      game.score += 100;
      game.events.push({ type: "explode", x: drone.x, z: drone.z, size: 1, color: "magenta" });
      drop(game, drone.x, drone.z, 0.17);
    }
    return true;
  }
  const target = game.rocks.find((item) => near(shot.x, shot.z, item.x, item.z, ROCK_RADIUS[item.size] + 0.12));
  if (target) {
    target.hp -= 1;
    target.flash = 0.1;
    game.events.push({ type: "spark", x: shot.x, z: shot.z });
    if (target.hp <= 0) {
      game.rocks.splice(game.rocks.indexOf(target), 1);
      breakRock(game, target);
    }
    return true;
  }
  return false;
}

export function stepGame(game: Game, delta: number, input: Input): void {
  if (game.phase !== "playing") return;
  const dt = Math.min(delta, 1 / 30);
  game.time += dt;
  const ship = game.ship;

  // Steering: the pointer pulls the ship towards it, the keys push it directly.
  const beforeX = ship.x;
  if (input.moveX || input.moveZ) {
    ship.x += input.moveX * 11 * dt;
    ship.z += input.moveZ * 8 * dt;
  } else if (input.target) {
    const dx = input.target.x - ship.x;
    const dz = input.target.z - ship.z;
    const distance = Math.hypot(dx, dz);
    const step = Math.min(distance, Math.min(distance * 12, 16) * dt);
    if (distance > 0.001) {
      ship.x += (dx / distance) * step;
      ship.z += (dz / distance) * step;
    }
  }
  ship.x = clamp(ship.x, -SHIP_X, SHIP_X);
  ship.z = clamp(ship.z, SHIP_MIN_Z, SHIP_MAX_Z);
  ship.bank += (clamp((ship.x - beforeX) / dt / 11, -1, 1) - ship.bank) * Math.min(1, dt * 10);
  ship.safe = Math.max(0, ship.safe - dt);
  for (const key of ["spread", "rapid", "shield"] as const) game.power[key] = Math.max(0, game.power[key] - dt);

  game.fireIn -= dt;
  if (input.firing && game.fireIn <= 0) {
    fire(game);
    game.fireIn = game.power.rapid > 0 ? 0.085 : 0.17;
  }

  if (game.queue.length) {
    game.spawnIn -= dt;
    // The mothership waits until the sky has mostly cleared.
    const waiting = game.queue[0] === "boss" && game.rocks.length + game.drones.length > 2;
    if (game.spawnIn <= 0 && !waiting) {
      spawn(game, game.queue.shift()!);
      game.spawnIn = Math.max(0.42, 1.15 - game.wave * 0.07) * (0.6 + (game.random?.wave() ?? Math.random()) * 0.8);
    }
  }

  for (const shot of game.shots) {
    shot.x += shot.vx * dt;
    shot.z += shot.vz * dt;
  }
  game.shots = game.shots.filter((shot) => shot.z > -12.5 && Math.abs(shot.x) < 12 && !strike(game, shot));

  for (const item of game.rocks) {
    item.x += item.vx * dt;
    item.z += item.vz * dt;
    item.flash = Math.max(0, item.flash - dt);
    if (Math.abs(item.x) > SHIP_X + 1 && Math.sign(item.vx) === Math.sign(item.x)) item.vx = -item.vx;
  }

  for (const drone of game.drones) {
    drone.age += dt;
    drone.flash = Math.max(0, drone.flash - dt);
    const leaving = drone.age > 14;
    if (leaving || drone.z < drone.holdZ) drone.z += (leaving ? 5 : 4.2) * dt;
    drone.x = clamp(drone.baseX + Math.sin(drone.age * 1.3) * 2.6, -SHIP_X - 0.5, SHIP_X + 0.5);
    drone.cooldown -= dt;
    if (drone.cooldown <= 0 && drone.z > -10 && drone.z < ship.z - 3) {
      const dx = ship.x - drone.x;
      const dz = ship.z - drone.z;
      const speed = Math.min(9, 5.5 + game.wave * 0.3) / Math.hypot(dx, dz);
      addShot(game, game.enemyShots, drone.x, drone.z + 0.6, dx * speed, dz * speed);
      drone.cooldown = Math.max(1, 2.6 - game.wave * 0.16) + (game.random?.fire() ?? Math.random());
    }
  }

  const boss = game.boss;
  if (boss) {
    boss.age += dt;
    boss.flash = Math.max(0, boss.flash - dt);
    if (boss.z < -6.2) boss.z += 2.6 * dt;
    boss.x = Math.sin(boss.age * 0.5) * 4.6;
    boss.cooldown -= dt;
    if (boss.cooldown <= 0 && boss.z > -8) {
      boss.volley += 1;
      if (boss.volley % 3 === 0) {
        // An aimed burst from the outer cannons.
        for (const side of [-1.2, 1.2]) {
          const dx = ship.x - (boss.x + side);
          const dz = ship.z - (boss.z + 1.3);
          const speed = 8 / Math.hypot(dx, dz);
          addShot(game, game.enemyShots, boss.x + side, boss.z + 1.3, dx * speed, dz * speed);
        }
      } else {
        const count = boss.volley % 2 ? 7 : 6;
        for (let i = 0; i < count; i += 1) {
          const angle = (i / (count - 1) - 0.5) * 1.5;
          addShot(game, game.enemyShots, boss.x, boss.z + 1.2, Math.sin(angle) * 5.6, Math.cos(angle) * 5.6);
        }
      }
      boss.cooldown = boss.hp < boss.maxHp / 2 ? 0.95 : 1.4;
    }
  }

  // Collisions with the ship.
  for (const shot of game.enemyShots) {
    shot.x += shot.vx * dt;
    shot.z += shot.vz * dt;
  }
  game.enemyShots = game.enemyShots.filter((shot) => {
    if (near(shot.x, shot.z, ship.x, ship.z, SHIP_RADIUS)) {
      hurt(game);
      return false;
    }
    return shot.z < EXIT_Z && shot.z > SPAWN_Z && Math.abs(shot.x) < 13;
  });
  game.rocks = game.rocks.filter((item) => {
    if (ship.safe <= 0 && near(item.x, item.z, ship.x, ship.z, ROCK_RADIUS[item.size] * 0.85 + SHIP_RADIUS)) {
      hurt(game);
      game.events.push({ type: "explode", x: item.x, z: item.z, size: ROCK_RADIUS[item.size], color: "rock" });
      return false;
    }
    return item.z < EXIT_Z;
  });
  game.drones = game.drones.filter((drone) => {
    if (ship.safe <= 0 && near(drone.x, drone.z, ship.x, ship.z, 0.8 + SHIP_RADIUS)) {
      hurt(game);
      game.events.push({ type: "explode", x: drone.x, z: drone.z, size: 1, color: "magenta" });
      return false;
    }
    return drone.z < EXIT_Z;
  });
  if (game.boss && near(game.boss.x, game.boss.z, ship.x, ship.z, 2.4)) hurt(game);

  game.powers = game.powers.filter((power) => {
    power.age += dt;
    power.z += 2.3 * dt;
    if (near(power.x, power.z, ship.x, ship.z, 1.05)) {
      if (power.kind === "repair") game.hull = gainLife(game.hull, MAX_HULL, game.hardcore);
      else game.power[power.kind] = power.kind === "shield" ? 14 : 12;
      game.events.push({ type: "pickup", x: ship.x, z: ship.z, kind: power.kind });
      return false;
    }
    return power.z < EXIT_Z;
  });

  if ((game.phase as Phase) !== "playing") return;
  if (!game.queue.length && !game.rocks.length && !game.drones.length && !game.boss) {
    if (game.nextWaveIn <= 0) {
      game.nextWaveIn = 2;
      game.score += points(game.wave * 100, game.hardcore);
      game.events.push({ type: "clear", wave: game.wave });
    } else {
      game.nextWaveIn -= dt;
      if (game.nextWaveIn <= 0) startWave(game, game.wave + 1);
    }
  }
}
