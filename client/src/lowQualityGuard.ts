// Page-wide parts of the Low (Data Saver) and Medium modes. Each game's <Canvas> sets its own resolution
// and shadows through useCanvasQuality; this module covers what a canvas prop cannot:
//   - MSAA antialiasing is not requested when a WebGL context is created,
//   - CSS drops backdrop blur, filters, glows and transitions across the page. Medium only drops
//     backdrop blur and the home screen's animations.

import { isLowQualityMode } from "./graphicsQuality";

const LOW = 'html[data-graphics-quality="low"]';
// Medium keeps shadows and brief status cues but drops the costly blur layers and idle animations.
const MEDIUM = 'html[data-graphics-quality="medium"]';

const LOW_QUALITY_CSS = `
${LOW} *, ${LOW} *::before, ${LOW} *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  box-shadow: none !important;
  text-shadow: none !important;
  filter: none !important;
  transition: none !important;
}
${LOW} #arena-screen *, ${LOW} #arena-screen *::before, ${LOW} #arena-screen *::after {
  animation: none !important;
}
${MEDIUM} *, ${MEDIUM} *::before, ${MEDIUM} *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
${MEDIUM} #arena-screen *:not([id^="arena-opponent-status-shimmer-"]),
${MEDIUM} #arena-screen *::before, ${MEDIUM} #arena-screen *::after {
  animation: none !important;
}
`;

function patchContextCreation() {
  if (typeof HTMLCanvasElement === "undefined") return;
  const proto = HTMLCanvasElement.prototype as HTMLCanvasElement & { __arenaPatched?: boolean };
  if (proto.__arenaPatched) return;
  proto.__arenaPatched = true;
  const original = proto.getContext;
  proto.getContext = function (this: HTMLCanvasElement, type: string, attributes?: unknown) {
    if (isLowQualityMode() && (type === "webgl" || type === "webgl2" || type === "experimental-webgl") && attributes && typeof attributes === "object") {
      attributes = { ...(attributes as Record<string, unknown>), antialias: false };
    }
    return (original as (this: HTMLCanvasElement, type: string, attributes?: unknown) => unknown).call(this, type, attributes);
  } as typeof proto.getContext;
}

function injectCss() {
  if (typeof document === "undefined" || !document.head) return;
  if (document.getElementById("arena-low-quality-css")) return;
  const style = document.createElement("style");
  style.id = "arena-low-quality-css";
  style.textContent = LOW_QUALITY_CSS;
  document.head.appendChild(style);
}

/** Install the page-wide Low Quality rules. Safe to call more than once. */
export function installLowQualityGuard() {
  try {
    patchContextCreation();
    injectCss();
  } catch {
    // Graphics guards are best-effort; never block the app from starting.
  }
}
