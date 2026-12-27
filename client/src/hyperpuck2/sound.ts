// Soft synthesized table sounds for Hyper Puck V2. They follow the Game volume setting.
import { getGameVolume } from "../audioSettings";

export function puckSounds() {
  let ctx: AudioContext | undefined;
  let muted = false;
  let last = 0;

  function tone(from: number, to: number, duration: number, volume: number, delay = 0, type: OscillatorType = "sine") {
    const Audio = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const level = getGameVolume();
    if (!Audio || muted || level <= 0) return;
    ctx ??= new Audio();
    if (ctx.state === "suspended") void ctx.resume();
    const at = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.001, volume * level), at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + duration);
  }

  return {
    setMuted(value: boolean) { muted = value; },
    /** A short clack, a little brighter the harder the hit. */
    hit(speed: number) {
      const now = Date.now();
      if (now - last < 45) return;
      last = now;
      const power = Math.min(1, speed / 1600);
      tone(620 + power * 420, 240, 0.06, 0.14 + power * 0.22, 0, "triangle");
    },
    wall(speed: number) {
      tone(330, 180, 0.05, 0.05 + Math.min(1, speed / 1600) * 0.12, 0, "triangle");
    },
    drop() { tone(520, 390, 0.09, 0.12); },
    goal(mine: boolean) {
      if (mine) { tone(523, 523, 0.14, 0.2); tone(784, 784, 0.24, 0.2, 0.11); }
      else tone(280, 175, 0.3, 0.18);
    },
    end(won: boolean) {
      const notes = won ? [523, 659, 784, 1046] : [392, 330, 262];
      notes.forEach((note, i) => tone(note, note, 0.24, 0.17, i * 0.13));
    },
    close() { void ctx?.close().catch(() => {}); ctx = undefined; },
  };
}
