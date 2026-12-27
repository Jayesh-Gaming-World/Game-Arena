import { getGameVolume } from "../audioSettings";

// Web Audio is unlocked by the roll gesture. Native clients play silently.
export function effects() {
  let ctx: AudioContext | undefined;
  function noise(hz:number, duration:number, volume:number, delay=0) {
    if (!ctx) return;
    const start=ctx.currentTime+delay;
    const data=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*duration),ctx.sampleRate);
    const channel=data.getChannelData(0);
    for(let i=0;i<channel.length;i++) channel[i]=Math.random()*2-1;
    const source=ctx.createBufferSource();
    source.buffer=data;
    const filter=ctx.createBiquadFilter();
    filter.type="bandpass";
    filter.frequency.value=hz;
    const gain=ctx.createGain();
    gain.gain.setValueAtTime(Math.max(.0001,volume*getGameVolume()),start);
    gain.gain.exponentialRampToValueAtTime(.001,start+duration);
    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start(start);
  }
  return {
    roll(seconds:number) {
      if (typeof AudioContext==="undefined") return;
      ctx ??= new AudioContext();
      void ctx.resume();
      noise(92,.32,.85);
      for(let t=0;t<seconds;t+=.14) noise(150+22*Math.sin(t*12),.52,.18,t);
    },
    hit(count:number) {
      for(let i=0;i<count;i++) {
        noise(1300+Math.random()*1700,.14,.22,i*.043);
        noise(390+Math.random()*270,.32,.5,i*.043);
      }
    },
    pause(held:boolean) {
      if (!ctx) return;
      // AudioContext's clock stops with the roll, including scheduled pin sounds.
      void (held ? ctx.suspend() : ctx.resume()).catch(()=>{});
    },
    close(){void ctx?.close();ctx=undefined;}
  };
}
