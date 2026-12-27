// Canvas drawing for Hyper Puck V2: a calm, frosted table. Everything is drawn in rink units
// and always shown upright, so the player defends the bottom goal and the CPU the top goal.
import { GOAL_HALF, LENGTH, MALLET_R, PUCK_R, WIDTH, type Game } from "./engine.ts";

/** Width of the slate rail around the ice, in rink units. */
export const RAIL = 34;

export type View = { vertical: boolean; scale: number; width: number; height: number };

/** Largest table that fits a box, in CSS pixels. */
export function fitView(boxWidth: number, boxHeight: number, vertical: boolean): View {
  const long = LENGTH + RAIL * 2;
  const short = WIDTH + RAIL * 2;
  const w = vertical ? short : long;
  const h = vertical ? long : short;
  const scale = Math.max(0.05, Math.min(boxWidth / w, boxHeight / h));
  return { vertical, scale, width: Math.floor(w * scale), height: Math.floor(h * scale) };
}

/** Rink position to CSS pixels inside the canvas. */
export function toScreen(view: View, u: number, v: number): { x: number; y: number } {
  return view.vertical
    ? { x: (v + RAIL) * view.scale, y: (LENGTH - u + RAIL) * view.scale }
    : { x: (u + RAIL) * view.scale, y: (v + RAIL) * view.scale };
}

export function toRink(view: View, x: number, y: number): { u: number; v: number } {
  return view.vertical
    ? { u: LENGTH + RAIL - y / view.scale, v: x / view.scale - RAIL }
    : { u: x / view.scale - RAIL, v: y / view.scale - RAIL };
}

export type Effects = {
  trail: { u: number; v: number }[];
  ripple: { u: number; v: number; age: number; mine: boolean } | null;
};

export const newEffects = (): Effects => ({ trail: [], ripple: null });

const MINE = "#1f4f8f";
const THEIRS = "#b8364a";

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * The parts that never move. Drawn once per size into its own canvas. Painted in table space
 * (x along the table, y across it) and rotated as a whole for tall screens.
 */
export function drawTable(ctx: CanvasRenderingContext2D, view: View, ratio: number): void {
  const s = view.scale * ratio;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (view.vertical) ctx.setTransform(0, -s, s, 0, RAIL * s, (LENGTH + RAIL) * s);
  else ctx.setTransform(s, 0, 0, s, RAIL * s, RAIL * s);

  // Brushed slate rail.
  const rail = ctx.createLinearGradient(0, -RAIL, 0, WIDTH + RAIL);
  rail.addColorStop(0, "#5d6a7b");
  rail.addColorStop(0.08, "#414c5c");
  rail.addColorStop(0.92, "#343e4d");
  rail.addColorStop(1, "#252d39");
  rounded(ctx, -RAIL, -RAIL, LENGTH + RAIL * 2, WIDTH + RAIL * 2, 58);
  ctx.fillStyle = rail;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.lineWidth = 0.7;
  for (let y = -RAIL, i = 0; y < WIDTH + RAIL; y += 3.1, i += 1) {
    ctx.strokeStyle = i % 3 === 0 ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.07)";
    ctx.beginPath();
    ctx.moveTo(-RAIL, y);
    ctx.lineTo(LENGTH + RAIL, y);
    ctx.stroke();
  }
  ctx.restore();

  // Frosted ice.
  const ice = ctx.createRadialGradient(LENGTH / 2, WIDTH / 2, 60, LENGTH / 2, WIDTH / 2, LENGTH * 0.66);
  ice.addColorStop(0, "#fbfdff");
  ice.addColorStop(0.65, "#eef4fa");
  ice.addColorStop(1, "#dbe6f0");
  rounded(ctx, 0, 0, LENGTH, WIDTH, 30);
  ctx.fillStyle = ice;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Air holes.
  ctx.fillStyle = "rgba(96, 122, 150, 0.16)";
  for (let x = 25; x < LENGTH; x += 40) {
    for (let y = 20; y < WIDTH; y += 40) {
      ctx.beginPath();
      ctx.arc(x, y, 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Creases.
  for (const [x, tint, from, to] of [[0, MINE, -Math.PI / 2, Math.PI / 2], [LENGTH, THEIRS, Math.PI / 2, Math.PI * 1.5]] as const) {
    ctx.beginPath();
    ctx.arc(x, WIDTH / 2, GOAL_HALF + 24, from, to);
    ctx.globalAlpha = 0.09;
    ctx.fillStyle = tint;
    ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // Center line and faceoff circle.
  ctx.lineWidth = 7;
  ctx.strokeStyle = "rgba(184, 54, 74, 0.75)";
  ctx.beginPath();
  ctx.moveTo(LENGTH / 2, 0);
  ctx.lineTo(LENGTH / 2, WIDTH);
  ctx.stroke();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "rgba(31, 79, 143, 0.6)";
  ctx.beginPath();
  ctx.arc(LENGTH / 2, WIDTH / 2, 96, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "rgba(31, 79, 143, 0.75)";
  ctx.beginPath();
  ctx.arc(LENGTH / 2, WIDTH / 2, 9, 0, Math.PI * 2);
  ctx.fill();
  // The rail casts a soft shadow onto the ice.
  for (let i = 0; i < 5; i += 1) {
    ctx.strokeStyle = "rgba(30, 45, 70, 0.045)";
    ctx.lineWidth = 6 + i * 6;
    rounded(ctx, 0, 0, LENGTH, WIDTH, 30);
    ctx.stroke();
  }
  ctx.restore();

  // Matte goal slots, each with a thin edge in its owner's color.
  for (const [x, tint] of [[-RAIL + 8, MINE], [LENGTH - 2, THEIRS]] as const) {
    rounded(ctx, x, WIDTH / 2 - GOAL_HALF, RAIL - 6, GOAL_HALF * 2, 9);
    ctx.fillStyle = "#121821";
    ctx.fill();
    ctx.fillStyle = tint;
    ctx.fillRect(x < 0 ? -4 : LENGTH, WIDTH / 2 - GOAL_HALF, 4, GOAL_HALF * 2);
  }
  for (const x of [0, LENGTH]) {
    for (const y of [WIDTH / 2 - GOAL_HALF, WIDTH / 2 + GOAL_HALF]) {
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = "#c7d1dd";
      ctx.fill();
    }
  }
}

function shadow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const soft = ctx.createRadialGradient(x, y + r * 0.22, r * 0.55, x, y + r * 0.22, r * 1.3);
  soft.addColorStop(0, "rgba(22, 36, 58, 0.34)");
  soft.addColorStop(1, "rgba(22, 36, 58, 0)");
  ctx.fillStyle = soft;
  ctx.beginPath();
  ctx.arc(x, y + r * 0.22, r * 1.3, 0, Math.PI * 2);
  ctx.fill();
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, light: string, dark: string) {
  const fill = ctx.createLinearGradient(x - r * 0.6, y - r, x + r * 0.6, y + r);
  fill.addColorStop(0, light);
  fill.addColorStop(1, dark);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function drawMallet(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, mine: boolean) {
  const [light, mid, dark] = mine ? ["#5b92d8", "#2a63ab", "#173d70"] : ["#e4707f", "#bd3b4f", "#7c2131"];
  shadow(ctx, x, y, r);
  disc(ctx, x, y, r, light, dark);
  disc(ctx, x, y, r * 0.78, dark, mid);
  disc(ctx, x, y - r * 0.02, r * 0.46, light, dark);
  ctx.beginPath();
  ctx.arc(x, y - r * 0.02, r * 0.43, Math.PI * 1.08, Math.PI * 1.72);
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = Math.max(1, r * 0.07);
  ctx.lineCap = "round";
  ctx.stroke();
}

export function drawPuck(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  shadow(ctx, x, y, r);
  disc(ctx, x, y, r, "#404b5c", "#10151d");
  ctx.beginPath();
  ctx.arc(x, y, r * 0.66, 0, Math.PI * 2);
  ctx.strokeStyle = "#e8a33d";
  ctx.lineWidth = Math.max(1, r * 0.13);
  ctx.stroke();
}

/** One frame: the cached table, then everything that moves. */
export function drawFrame(
  ctx: CanvasRenderingContext2D, table: CanvasImageSource, view: View, ratio: number, game: Game, effects: Effects, dt: number,
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.drawImage(table, 0, 0);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const s = view.scale;
  const { puck } = game;

  if (effects.ripple) {
    const { u, v, age, mine } = effects.ripple;
    const at = toScreen(view, u, v);
    const t = age / 0.8;
    if (t >= 1) effects.ripple = null;
    else {
      // A quiet ring spreading from the goal mouth. No flashes.
      ctx.save();
      const a = toScreen(view, 0, 0);
      const b = toScreen(view, LENGTH, WIDTH);
      ctx.beginPath();
      ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.clip();
      ctx.beginPath();
      ctx.arc(at.x, at.y, (GOAL_HALF * 0.5 + 230 * (1 - (1 - t) ** 3)) * s, 0, Math.PI * 2);
      ctx.strokeStyle = mine ? MINE : THEIRS;
      ctx.globalAlpha = 0.4 * (1 - t);
      ctx.lineWidth = 9 * s;
      ctx.stroke();
      ctx.restore();
      effects.ripple.age += dt;
    }
  }

  // A short tapered glide trail, only on fast shots.
  const speed = Math.hypot(puck.vu, puck.vv);
  if (game.phase === "play" && speed > 650) effects.trail.push({ u: puck.u, v: puck.v });
  else effects.trail.shift();
  while (effects.trail.length > 8) effects.trail.shift();
  for (let i = 1; i < effects.trail.length; i += 1) {
    const from = toScreen(view, effects.trail[i - 1].u, effects.trail[i - 1].v);
    const to = toScreen(view, effects.trail[i].u, effects.trail[i].v);
    const share = i / effects.trail.length;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.strokeStyle = "rgba(48, 66, 92, " + (0.2 * share).toFixed(3) + ")";
    ctx.lineWidth = PUCK_R * 1.7 * share * s;
    ctx.lineCap = "round";
    ctx.stroke();
  }

  const mine = toScreen(view, game.player.u, game.player.v);
  const theirs = toScreen(view, game.ai.u, game.ai.v);
  if (game.phase !== "goal" && game.phase !== "over") {
    const at = toScreen(view, puck.u, puck.v);
    if (game.phase === "drop") {
      // A ring closes onto the puck as it becomes live.
      ctx.beginPath();
      ctx.arc(at.x, at.y, (PUCK_R + 8 + 46 * Math.max(0, game.timer)) * s, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(232, 163, 61, 0.8)";
      ctx.lineWidth = 4 * s;
      ctx.stroke();
    }
    drawPuck(ctx, at.x, at.y, PUCK_R * s);
  }
  drawMallet(ctx, mine.x, mine.y, MALLET_R * s, true);
  drawMallet(ctx, theirs.x, theirs.y, MALLET_R * s, false);
}
