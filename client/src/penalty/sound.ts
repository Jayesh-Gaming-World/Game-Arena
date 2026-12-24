// Web Audio is unlocked by the first press. Native clients play silently.
import { getGameVolume } from "../audioSettings";
export function effects() {
  let ctx: AudioContext | undefined;

  function ready() {
    if (typeof AudioContext === "undefined") return undefined;
    ctx ??= new AudioContext();
    void ctx.resume();
    return ctx;
  }

  function noise(hz: number, duration: number, volume: number, delay = 0, q = 1, attack = 0.005) {
    const audio = ready();
    const level = volume * getGameVolume();
    if (!audio || level <= 0) return;
    const start = audio.currentTime + delay;
    const data = audio.createBuffer(1, Math.ceil(audio.sampleRate * duration), audio.sampleRate);
    const channel = data.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = Math.random() * 2 - 1;
    const source = audio.createBufferSource();
    source.buffer = data;
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = hz;
    filter.Q.value = q;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    source.connect(filter).connect(gain).connect(audio.destination);
    source.start(start);
  }

  function tone(from: number, to: number, duration: number, volume: number, delay = 0, type: OscillatorType = "sine") {
    const audio = ready();
    const level = volume * getGameVolume();
    if (!audio || level <= 0) return;
    const start = audio.currentTime + delay;
    const osc = audio.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(to, start + duration);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(level, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + duration);
  }

  return {
    unlock() {
      ready();
    },
    whistle() {
      tone(2350, 2300, 0.16, 0.08, 0, "square");
      tone(2350, 2250, 0.34, 0.08, 0.22, "square");
    },
    kick(power: number) {
      tone(170, 45, 0.18, 0.5 + power * 0.4);
      noise(900, 0.09, 0.5);
    },
    goal() {
      noise(2600, 0.35, 0.25);
      noise(750, 2.3, 0.55, 0.05, 0.7, 0.25);
      noise(1400, 1.9, 0.3, 0.1, 0.8, 0.35);
      [523, 659, 784, 1047].forEach((hz, i) => tone(hz, hz, 0.22, 0.09, 0.1 + i * 0.09, "triangle"));
    },
    saved() {
      noise(420, 0.12, 0.9);
      noise(520, 1.2, 0.3, 0.12, 0.8, 0.2);
    },
    post() {
      tone(980, 940, 0.6, 0.3, 0, "triangle");
      tone(1630, 1590, 0.4, 0.15);
      noise(500, 1.1, 0.25, 0.15, 0.8, 0.2);
    },
    miss() {
      noise(330, 1.3, 0.35, 0.1, 1, 0.3);
      tone(300, 190, 0.5, 0.1, 0.1, "sawtooth");
    },
    close() {
      void ctx?.close();
      ctx = undefined;
    },
  };
}
