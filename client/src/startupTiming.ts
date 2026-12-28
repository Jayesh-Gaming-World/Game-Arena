/** Startup marks are per document, never sent to a server. */
export type StartupStage =
  | "auth-settled" | "catalog-request" | "catalog-settled" | "catalog-ready"
  | "lobby-painted" | "wallet-settled";

export function markStartup(
  stage: StartupStage,
  timing: Pick<Performance, "mark" | "getEntriesByName"> | undefined =
    typeof document !== "undefined" ? globalThis.performance : undefined,
) {
  try {
    const name = "arena:startup:" + stage;
    if (timing && !timing.getEntriesByName(name, "mark").length) timing.mark(name);
  } catch { /* Timing is optional and never blocks the lobby. */ }
}

/** Two frames give React's committed DOM a chance to paint before background work.
 * A bounded timer is optional for throttled/hidden tabs; don't use that timer for paint metrics.
 */
export function afterPaint(
  callback: () => void,
  fallbackMs: number | null = 300,
  clock: Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame" | "setTimeout" | "clearTimeout"> = window,
): () => void {
  let done = false;
  let first: number | undefined;
  let second: number | undefined;
  let timer: number | undefined;
  const cleanup = () => {
    if (first !== undefined) clock.cancelAnimationFrame(first);
    if (second !== undefined) clock.cancelAnimationFrame(second);
    if (timer !== undefined) clock.clearTimeout(timer);
  };
  const finish = () => {
    if (done) return;
    done = true;
    cleanup();
    callback();
  };
  if (typeof clock.requestAnimationFrame === "function") {
    first = clock.requestAnimationFrame(() => {
      second = clock.requestAnimationFrame(finish);
    });
  }
  if (fallbackMs !== null) timer = clock.setTimeout(finish, fallbackMs);
  return () => { done = true; cleanup(); };
}

/** Lazily warm login metadata when requested; an immediate click shares the same
 * in-flight request. Never reuse metadata across API bases or cache a failure.
 */
export function createStartupRequestCache<T>() {
  let current: { key: string; promise: Promise<T> } | undefined;
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      if (current?.key === key) return current.promise;
      const promise = Promise.resolve().then(load);
      current = { key, promise };
      void promise.catch(() => {
        if (current?.promise === promise) current = undefined;
      });
      return promise;
    },
  };
}
