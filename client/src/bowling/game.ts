export type Frame = number[];
export const freshRack = () => Array.from({length: 10}, (_, i) => i);

export function complete(frame: Frame, index: number) {
  if (index < 9) return frame[0] === 10 || frame.length === 2;
  return frame.length === 3 || (frame.length === 2 && frame[0] + frame[1] < 10);
}

export function totals(frames: Frame[]) {
  let sum = 0;
  return frames.map((f, i) => {
    if (!complete(f, i)) return null;
    const bonus = i === 9 ? 0 : f[0] === 10 ? 2 : f[0] + f[1] === 10 ? 1 : 0;
    const next = frames.slice(i + 1).flat();
    if (next.length < bonus) return null;
    sum += [...f, ...next.slice(0, bonus)].reduce((a,b) => a+b, 0);
    return sum;
  });
}

function symbol(n: number, i: number, frame: Frame) {
  if (i && frame[i-1] !== 10 && (i === 1 || frame[0] === 10) && frame[i-1]+n === 10) return "/";
  return n === 10 ? "X" : n || "–";
}

export function symbols(f: Frame) {
  return f.map(symbol).join(" ");
}

export function newMatch(players: number) {
  return {cards: Array.from({length: players}, (): Frame[] => [[]]), player: 0, rack: freshRack(), done: false};
}

export function advance(match: ReturnType<typeof newMatch>, left: number[]) {
  const cards = match.cards.map(card => card.map(f => f.slice()));
  let player = match.player;
  const card = cards[player];
  const f = card[card.length-1];
  f.push(match.rack.length - left.length);
  const end = complete(f, card.length-1);
  if (end) player = (player+1) % cards.length;
  const next = cards[player];
  const finished = complete(next[next.length-1],next.length-1);
  const done = finished && next.length === 10;
  if (finished && !done) next.push([]);
  return {cards, player, rack: end || !left.length ? freshRack() : left, done};
}

// Scene units are quarter metres. z points back toward the player.
export const deck = freshRack().map(i => {
  const row = Math.floor((Math.sqrt(8*i+1)-1)/2);
  return {x: (i-row*(row+2)/2)*1.22, z: -row*1.056};
});
export type Shot = {start: number; aim: number; hook: number; speed: number};
export const distance = 72;
export function path(s: Shot, t: number) {
  return s.start + (s.aim-s.start)*t + s.hook*t*t*t*t;
}
export const hz = 120;
export function simulate(s: Shot, rack: number[], power = false) {
  const pins = rack.map(id => ({...deck[id], id, vx:0, vz:0, fall:-1, angle:0}));
  const ball = {x:s.start,z:distance,vx:0,vz:-s.speed};
  let gutter = 0, hit = false;
  const impact = distance/s.speed;
  const samples = [];
  const contacts: number[] = [];
  for (let step=0; step<=Math.ceil((impact+1.6)*hz); step++) {
    const time = step/hz;
    if (step) {
      ball.z += ball.vz/hz;
      if (!hit && !gutter) {
        const x = path(s,1-ball.z/distance);
        ball.vx = (x-ball.x)*hz;
        if (Math.abs(x)>2.14) gutter = Math.sign(x);
      }
      ball.x += gutter ? (gutter*2.58-ball.x)*0.18 : ball.vx/hz;
    }
    function topple(p: typeof pins[number]) {
      if (p.fall < 0 && Math.hypot(p.vx,p.vz)>1.45) {
        p.fall = time;
        p.angle = Math.atan2(p.vx,p.vz);
        contacts.push(time);
      }
    }
    // Normal impulses with a heavier ball and equal-mass pins.
    function collide(a: typeof ball, b: typeof pins[number], radius: number, mass: number) {
      const dx=b.x-a.x, dz=b.z-a.z, d=Math.hypot(dx,dz);
      if (!d || d>radius) return;
      const nx=dx/d, nz=dz/d;
      const closing=(a.vx-b.vx)*nx+(a.vz-b.vz)*nz;
      if (closing<=0) return;
      const impulse=1.48*closing/(1+1/mass);
      a.vx-=impulse*nx/mass; a.vz-=impulse*nz/mass;
      b.vx+=impulse*nx; b.vz+=impulse*nz;
      topple(b);
      if (a===ball) hit=true;
    }
    if (ball.z<1 || hit) pins.forEach((p,i) => {
      // The Power Ball boost is heavier and a little wider.
      if (!gutter) collide(ball,p,power?0.78:0.675,power?7.5:4.5);
      for (let j=0;j<i;j++) {
        collide(p,pins[j],p.fall>=0 || pins[j].fall>=0 ? 0.69 : 0.49,1);
        topple(p);
      }
      p.x+=p.vx/hz; p.z+=p.vz/hz;
      if (Math.abs(p.x)>2.91 && p.x*p.vx>0) p.vx*=-0.38;
      p.vx*=0.977; p.vz*=0.977;
    });
    samples.push({x:ball.x,z:ball.z,gutter,pins:pins.map(p=>({x:p.x,z:p.z}))});
  }
  return {samples, pins, contacts, impact, speed:s.speed, left:pins.filter(p=>p.fall<0).map(p=>p.id), gutter};
}
// Capture the mark before the turn advances so the lane, replay and scorecard agree.
export function markRoll(match: ReturnType<typeof newMatch>, roll: ReturnType<typeof simulate>) {
  const card = match.cards[match.player];
  const frame = card[card.length - 1];
  const count = match.rack.length - roll.left.length;
  return {...roll, mark: symbol(count, frame.length, frame)};
}

export type Roll = ReturnType<typeof markRoll>;
