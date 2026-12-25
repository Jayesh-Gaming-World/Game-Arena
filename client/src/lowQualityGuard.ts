// Keep lobby effects and WebGL context setup independent of the 3D engine.
import { isLowQualityMode } from "./graphicsQuality";

const LOW_QUALITY_CSS = `
html[data-low-quality="true"] *,
html[data-low-quality="true"] *::before,
html[data-low-quality="true"] *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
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

export function installLowQualityGuard() {
  patchContextCreation();
  injectCss();
}
