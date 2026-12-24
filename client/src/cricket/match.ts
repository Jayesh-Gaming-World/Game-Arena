export const rope = 58;
export const windup = 0.85;
export const swingTime = 0.12;
export type Stroke = "Drive" | "Loft";
export type Swing = { stroke: Stroke; at: number };
export type Delivery = { speed: number; line: number; bounce: number; turn: number };
export type Result = {
  runs: number; out: boolean; timing: string; direction: number;
  pace: number; lift: number; duration: number;
};
export type Play = { delivery: Delivery; time: number; swing?: Swing; result?: Result };

export function delivery(index: number, random = Math.random): Delivery {
  if (index === 0) return { speed: 96, line: 0, bounce: 0.72, turn: 0 };
  const spin = random() < 0.35;
  return {
    speed: Math.round((spin ? 76 : 99) + random() * (index < 6 ? 14 : 27)),
    line: (random() - 0.5) * 0.52,
    bounce: 0.62 + random() * 0.23,
    turn: spin ? (random() - 0.5) * 0.36 : 0,
  };
}

// Slow the incoming ball for touch controls. The meter marks swing start.
export const contact = (d: Delivery) => windup + 18 * 3.6 / d.speed * 1.65;
export const sweetSpot = (d: Delivery) => contact(d) - swingTime;

export function incoming(d: Delivery, time: number) {
  const t = Math.max(0, (time - windup) / (contact(d) - windup));
  const after = Math.max(0, (t - d.bounce) / (1 - d.bounce));
  const before = Math.min(1, t / d.bounce);
  const height = 0.29 + (0.85 - d.bounce) * 1.25;
  return {
    x: (d.line - d.turn) * t + d.turn * after + 0.63 * (1 - t),
    y: 0.06 + (1 - before) * (2.16 + before * 1.1) + after * (height + 0.1 - after * 0.1),
    z: 18 * (t - 1),
  };
}

export function resolve(d: Delivery, swing?: Swing): Result {
  const error = swing ? swing.at - sweetSpot(d) : 1;
  const loft = swing?.stroke === "Loft";
  const accuracy = 1 - Math.abs(error) / (loft ? 0.14 : 0.21);
  const timing = !swing ? "No shot" : Math.abs(error) <= 0.045 ? "Perfect" : error < 0 ? "Early" : "Late";
  if (accuracy <= 0) {
    const atStumps = incoming(d, contact(d) + (contact(d) - windup) / 18);
    return { runs: 0, out: Math.abs(atStumps.x) < 0.16 && atStumps.y < 0.79,
      timing, direction: 0, pace: 0, lift: 0, duration: 0.92 };
  }
  const direction = Math.max(-1.2, Math.min(1.2, error * 5 + d.line * 2.3));
  const pace = 9 + 17 * accuracy;
  const lift = loft ? 6 + 13 * accuracy : 1.4 + accuracy;
  const height = incoming(d, contact(d)).y;
  const airborne = (lift + Math.sqrt(lift * lift + 19.62 * height)) / 9.81;
  const carry = pace * airborne;
  const distance = carry + pace * pace / 10;
  const runs = carry >= rope ? 6 : distance >= rope ? 4 : distance >= 30 ? 2 : distance >= 14 ? 1 : 0;
  const rollTime = (pace - Math.sqrt(Math.max(0, pace * pace - 10 * (rope - carry)))) / 5;
  const duration = (carry >= rope ? rope / pace : airborne + rollTime) / 1.65 + 0.55;
  return { runs, out: false, timing, direction, pace, lift, duration };
}

export function position(play: Play) {
  const { delivery: d, result: r, time } = play;
  const hit = contact(d);
  if (!r?.pace) return incoming(d, Math.min(time, hit + 0.2));
  const t = Math.max(0, time - hit) * 1.65;
  const start = incoming(d, hit);
  const air = (r.lift + Math.sqrt(r.lift ** 2 + 19.62 * start.y)) / 9.81;
  const ground = Math.max(0, t - air);
  const rolling = Math.min(ground, r.pace / 5);
  const range = Math.min(65, r.pace * (Math.min(t, air) + rolling) - 2.5 * rolling ** 2);
  return {
    x: start.x + Math.sin(r.direction) * range,
    y: ground ? 0.06 + 0.32 * Math.abs(Math.sin(ground * 10)) * Math.exp(-ground * 2) :
      Math.max(0.06, start.y + r.lift * t - 4.905 * t * t),
    z: -Math.cos(r.direction) * range,
  };
}

export type Role = "Batting" | "Bowling";
export type Overs = 2 | 4 | 6;
export type Variation = "Pace" | "Yorker" | "Spin";

export type Innings = {runs:number; lost:number; deliveries:number};

export function currentRole(first:Role, opening:Innings|null):Role {
  if (!opening) return first;
  return first==="Batting" ? "Bowling" : "Batting";
}

export function score(results: Result[], overs: Overs, role: Role, opening:Innings|null=null) {
  const runs = results.reduce((n, r) => n + r.runs, 0);
  const lost = results.filter(r => r.out).length;
  const target = opening ? opening.runs + 1 : null;
  const remaining = overs * 6 - results.length;
  const wickets = 10;
  const chased = target !== null && runs >= target;
  const done = lost >= wickets || remaining <= 0;
  const complete = done && opening !== null;
  const tie = complete && runs === opening.runs;
  const won = complete && !tie && (role === "Batting" ? chased : !chased);
  return { runs, lost, target, remaining, wickets, won, tie, done, complete };
}

export const release = 0.68;
export function bowl(variation: Variation, line: number, at: number): Delivery {
  const error = at - release;
  const spin = variation === "Spin";
  const accuracy = Math.max(0, 1 - Math.abs(error) * 3);
  return {
    speed: Math.round((spin ? 73 : 101) + (spin ? 13 : 36) * accuracy),
    bounce: variation === "Yorker" ? 0.88 : spin ? 0.65 : 0.74,
    turn: spin ? (line > 0 ? -0.19 : 0.19) : 0,
    line: line * 0.105 + error * 0.52,
  };
}

// A batter learns repeated deliveries. Well-timed changes of pace widen its error.
export function computer(d: Delivery, at: number, streak: number, random = Math.random): Swing {
  const control = Math.max(0, 1 - Math.abs(at - release) * 4);
  const difficulty = control * (0.16 + Math.abs(d.turn) * 0.32 + Math.abs(d.line) * 0.47)
    / (1 + streak * 0.35);
  const offset = (random() * 2 - 1) * (0.093 + difficulty);
  return { stroke: random() < 0.45 ? "Loft" : "Drive", at: sweetSpot(d) + offset };
}

export function overRows(results: Result[], overs: Overs) {
  return Array.from({length:overs}, (_, over) =>
    Array.from({length:6}, (_, ball) => results[over*6+ball] ?? null)
  );
}
