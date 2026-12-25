// Preloads the lobby artwork before the app's scripts run: the full art in High, the smaller
// copies in Medium, nothing in Low Quality (Data Saver), which never draws it. Mirrors resolveGraphicsQuality in client/src/graphicsQuality.ts.
export function artPreloadScript(hrefs, mediumHrefs = hrefs) {
  if (!hrefs.length) return "";
  return `<script id="arena-art-preload">(() => {
  let pref = null;
  try { pref = localStorage.getItem("arena_graphics_quality"); } catch {}
  if (!pref) pref = (document.cookie.match(/(?:^|; )arena_graphics_quality=([^;]*)/) || [])[1];
  const net = navigator.connection || {};
  const slow = net.saveData === true || net.effectiveType === "2g" || net.effectiveType === "slow-2g";
  const touchFirst = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const quality = pref === "high" || pref === "medium" || pref === "low" ? pref : slow ? "low" : touchFirst ? "medium" : "high";
  document.documentElement.dataset.graphicsQuality = quality;
  if (quality === "low") return;
  for (const href of quality === "medium" ? ${JSON.stringify(mediumHrefs)} : ${JSON.stringify(hrefs)}) {
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "image";
    link.href = href;
    document.head.appendChild(link);
  }
})();<\/script>`;
}
