// Read only coarse timing numbers. Never retain or export URLs, headers, tokens,
// user details, or send telemetry. Performance time origin is navigation start.
const elapsed = (value: number | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
const difference = (end: number | undefined, start: number | undefined) =>
  typeof end === "number" && typeof start === "number" && end >= start ? elapsed(end - start) : null;

type Timeline = Pick<Performance, "getEntriesByType" | "getEntriesByName">;

export function readStartupMetrics(timeline: Timeline | undefined, origin: string) {
  const byType = (type: string) => timeline?.getEntriesByType?.(type) ?? [];
  const nav = byType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const mark = (name: string) => elapsed(timeline?.getEntriesByName?.("arena:startup:" + name, "mark")[0]?.startTime);
  const catalogRequested = mark("catalog-request");
  const catalogSettled = mark("catalog-settled");
  const catalogReady = mark("catalog-ready");
  // Use the first observed response, not a later periodic refresh. If the
  // resource timeline entry was evicted or unavailable, show unknown.
  const catalog = catalogRequested === null || catalogSettled === null ? undefined :
    (byType("resource") as PerformanceResourceTiming[]).find(entry => {
      try {
        const url = new URL(entry.name);
        return url.origin === origin && url.pathname === "/api/games/status" &&
          entry.responseEnd > 0 && entry.responseEnd <= catalogSettled + 1;
      } catch { return false; }
    });
  // The exported HTML preloads this request before React starts; include its
  // earlier start when Resource Timing exposes it.
  const catalogStart = catalog ? Math.min(catalog.startTime, catalogRequested ?? catalog.startTime) : catalogRequested;
  const gateWait = catalog?.serverTiming?.find(item => item.name === "arena-service-wait")?.duration;
  const firstPaint = byType("paint").find(item => item.name === "first-contentful-paint");
  const navigation = nav?.type === "reload" ? "Reload" : nav?.type === "navigate" ? "Navigation" :
    nav?.type === "back_forward" ? "Back/forward" : "Unavailable";
  const htmlDelivery = nav && nav.transferSize > 0 ? "Network transfer" :
    nav && nav.transferSize === 0 && nav.decodedBodySize > 0 ? "Cache / local response" : "Unavailable";
  return {
    navigation, htmlDelivery,
    htmlFirstByte: elapsed(nav?.responseStart),
    htmlEnd: elapsed(nav?.responseEnd),
    firstPaint: elapsed(firstPaint?.startTime),
    lobbyPaint: mark("lobby-painted"),
    catalogRequested, catalogSettled, catalogReady,
    catalogLatency: catalogStart !== null && catalogSettled !== null ? difference(catalogSettled, catalogStart) : null,
    serviceWait: elapsed(gateWait),
    authSettled: mark("auth-settled"),
    walletSettled: mark("wallet-settled"),
  };
}
