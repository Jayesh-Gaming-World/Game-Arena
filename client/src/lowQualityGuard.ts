// Shared Low Quality (Data Saver) guard for WebGL rendering and page effects.
//
// There is no single shared <Canvas> helper: every game creates its own react-three-fiber canvas.
// Instead of editing each game's stage file, this module patches the shared three.js renderer
// prototype once at startup, so every game's renderer picks up Low mode:
//   - device pixel ratio is capped at 1 (a 2x/3x phone screen shades 4x-9x fewer pixels),
//   - shadow maps are switched off,
//   - MSAA antialiasing is not requested when the WebGL context is created.
// It also sets <html data-low-quality="true"> and injects CSS that removes backdrop blur and
// expensive filters in Low mode. Switching modes applies live to renderers already on screen.

import * as THREE from "three";
import { isLowQualityMode, subscribeGraphicsQuality } from "./graphicsQuality";

const LOW_QUALITY_CSS = `
html[data-low-quality="true"] *,
html[data-low-quality="true"] *::before,
html[data-low-quality="true"] *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
`;

type TrackedRenderer = THREE.WebGLRenderer & { __arenaRequestedPixelRatio?: number; __arenaShadowsBeforeLow?: boolean };

const renderers = new Set<TrackedRenderer>();
let installed = false;

function applyPixelRatio(renderer: TrackedRenderer) {
  const requested = renderer.__arenaRequestedPixelRatio ?? renderer.getPixelRatio();
  const target = isLowQualityMode() ? Math.min(requested, 1) : requested;
  if (renderer.getPixelRatio() !== target) {
    originalSetPixelRatio.call(renderer, target);
    // Keep the drawing buffer in sync with the new ratio.
    const size = renderer.getSize(new THREE.Vector2());
    originalSetSize.call(renderer, size.x, size.y, false);
  }
}

function applyShadows(renderer: TrackedRenderer) {
  const shadowMap = renderer.shadowMap;
  if (!shadowMap) return;
  if (isLowQualityMode()) {
    if (renderer.__arenaShadowsBeforeLow === undefined) renderer.__arenaShadowsBeforeLow = shadowMap.enabled;
    shadowMap.enabled = false;
  } else if (renderer.__arenaShadowsBeforeLow !== undefined) {
    shadowMap.enabled = renderer.__arenaShadowsBeforeLow;
    renderer.__arenaShadowsBeforeLow = undefined;
    shadowMap.needsUpdate = true;
  }
}

let originalSetPixelRatio: THREE.WebGLRenderer["setPixelRatio"];
let originalSetSize: THREE.WebGLRenderer["setSize"];

function patchRenderers() {
  const proto = THREE.WebGLRenderer.prototype as THREE.WebGLRenderer & { __arenaPatched?: boolean };
  if (proto.__arenaPatched) return;
  proto.__arenaPatched = true;
  originalSetPixelRatio = proto.setPixelRatio;
  originalSetSize = proto.setSize;
  const originalRender = proto.render;
  const originalDispose = proto.dispose;

  proto.setPixelRatio = function (this: TrackedRenderer, value: number) {
    this.__arenaRequestedPixelRatio = value;
    renderers.add(this);
    return originalSetPixelRatio.call(this, isLowQualityMode() ? Math.min(value, 1) : value);
  };

  proto.render = function (this: TrackedRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
    if (!renderers.has(this)) {
      renderers.add(this);
      if (isLowQualityMode()) applyPixelRatio(this);
    }
    if (isLowQualityMode()) {
      if (this.shadowMap && this.shadowMap.enabled) {
        if (this.__arenaShadowsBeforeLow === undefined) this.__arenaShadowsBeforeLow = true;
        this.shadowMap.enabled = false;
      }
    } else if (this.__arenaShadowsBeforeLow !== undefined) {
      applyShadows(this);
    }
    return originalRender.call(this, scene, camera);
  };

  proto.dispose = function (this: TrackedRenderer) {
    renderers.delete(this);
    return originalDispose.call(this);
  };
}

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

function refreshAll() {
  for (const renderer of renderers) {
    try {
      applyPixelRatio(renderer);
      applyShadows(renderer);
    } catch {
      // A renderer that is being torn down must not break the others.
    }
  }
}

/** Install the shared Low Quality guard. Safe to call more than once. */
export function installLowQualityGuard() {
  if (installed) return;
  installed = true;
  try {
    patchRenderers();
    patchContextCreation();
    injectCss();
  } catch {
    // Graphics guards are best-effort; never block the app from starting.
  }
  subscribeGraphicsQuality(() => refreshAll());
}
