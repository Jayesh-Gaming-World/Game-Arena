import type { GateGame } from "./gameAssets";

export type Run = {
  game: GateGame;
  quality: string;
  start: number;
  assets?: number;
  play?: number;
  matchStart?: number;
  bytes: number;
  packs: number;
  decode: number;
  frames: number;
  elapsed: number;
  slow: number;
  previous?: number;
};

export const history: Run[] = [];
let click: { title: string; time: number } | undefined;
export function selectGame(title: string) {
  if (typeof window !== "undefined") click = { title, time: performance.now() };
}

export function beginRun(game: GateGame, title: string, quality: string, now: number): Run {
  const start = click?.title === title && now - click.time < 2000 ? click.time : now;
  click = undefined;
  return { game, quality, start, bytes: 0, packs: 0, decode: 0, frames: 0, elapsed: 0, slow: 0 };
}

export function finishRun(run: Run, now: number) {
  if (run.play !== undefined) return;
  run.play = now - (run.matchStart ?? run.start);
  history.push(run);
  // Retain the first and the most recent visits per game.
  const visits = history.filter(item => item.game === run.game);
  if (visits.length > 20) history.splice(history.indexOf(visits[1]), 1);
}

export function frame(run: Run, now: number, visible: boolean) {
  if (run.play === undefined || run.elapsed >= 10000) return;
  const previous = run.previous;
  run.previous = visible ? now : undefined;
  if (!visible || previous === undefined || now <= previous) return;
  const delta = now - previous;
  run.frames++;
  run.elapsed += delta;
  if (delta > 1000 / 30) run.slow++;
}

// The worker owns its own resource timeline. Count it separately from page
// requests, and never include API calls, credentials, URLs or player data.
export function observeLoad(run: Run) {
  const collect = (entries: PerformanceEntry[]) => {
    for (const entry of entries as PerformanceResourceTiming[]) {
      if (entry.startTime < run.start) continue;
      const url = new URL(entry.name, location.href);
      if (url.origin === location.origin && /^\/(assets|_expo)\//.test(url.pathname)) {
        run.bytes += entry.transferSize || 0;
      }
    }
  };
  const packed = (event: Event) => {
    const data = (event as CustomEvent).detail;
    if (data?.start < run.start || !Number.isFinite(data?.ms)) return;
    run.bytes += data.bytes || 0;
    run.decode += data.ms;
    run.packs++;
  };
  window.addEventListener("arena:model", packed);
  let observer: PerformanceObserver | undefined;
  try {
    observer = new PerformanceObserver(list => collect(list.getEntries()));
    observer.observe({ type: "resource", buffered: true });
  } catch { observer = undefined; }
  const hide = () => { run.previous = undefined; };
  document.addEventListener("visibilitychange", hide);
  function stopLoading() {
    if (observer) collect(observer.takeRecords());
    observer?.disconnect();
    observer = undefined;
    window.removeEventListener("arena:model", packed);
  }
  return {
    stopLoading,
    close() {
      stopLoading();
      document.removeEventListener("visibilitychange", hide);
    },
  };
}
