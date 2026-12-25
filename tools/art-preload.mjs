// Preloads the lobby artwork before the app's scripts run, except in Low Quality (Data Saver)
// mode, which never draws it. Mirrors resolveGraphicsQuality in client/src/graphicsQuality.ts.
export function artPreloadScript(hrefs) {
  if (!hrefs.length) return "";
  return `<script id="arena-art-preload">(() => {
  let pref = null;
  try { pref = localStorage.getItem("arena_graphics_quality"); } catch {}
  if (!pref) pref = (document.cookie.match(/(?:^|; )arena_graphics_quality=([^;]*)/) || [])[1];
  const net = navigator.connection || {};
  const low = pref === "low" || (pref !== "high" && (net.saveData === true || net.effectiveType === "2g" || net.effectiveType === "slow-2g"));
  document.documentElement.dataset.graphicsQuality = low ? "low" : "high";
  if (low) return;
  for (const href of ${JSON.stringify(hrefs)}) {
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "image";
    link.href = href;
    document.head.appendChild(link);
  }
})();<\/script>`;
}
