import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";

type ImageData = { width: number; height: number; pixels: Uint8Array<ArrayBuffer> };
type Result = { transfer: number; unpackMs: number; glb: ArrayBuffer; images: Record<number, ImageData> };
type Manifest = { worker: string; models: Record<string, string> };
let worker: Worker | undefined;
let disabled = false;
let sequence = 0;
const pending = new Map<number, (result?: Result) => void>();

function stopWorker() {
  disabled = true;
  worker?.terminate();
  worker = undefined;
  for (const finish of pending.values()) finish();
}

function decode(script: string, url: string): Promise<Result | undefined> {
  if (!worker) {
    worker = new Worker(script, { type: "module" });
    worker.onerror = worker.onmessageerror = stopWorker;
    worker.onmessage = ({ data }) => pending.get(data.id)?.(data.failed ? undefined : data);
  }
  const id = ++sequence;
  return new Promise(resolve => {
    const timer = setTimeout(stopWorker, 20000);
    pending.set(id, result => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    });
    try {
      worker!.postMessage({ id, url });
    } catch {
      stopWorker();
    }
  });
}

// Keep the original GLB available for native, non-Docker hosts and browsers
// without worker/WASM support. Only use a pack from this exact build.
export async function loadPackedModel(uri: string): Promise<GLTF | undefined> {
  if (disabled || typeof window === "undefined" || typeof Worker === "undefined") return;
  const manifest = (window as Window & { __arenaModels?: Manifest }).__arenaModels;
  if (!manifest) return;
  const url = manifest.models[new URL(uri, window.location.href).pathname];
  if (!url) return;
  try {
    const start = performance.now();
    const result = await decode(manifest.worker, url);
    if (!result) return;
    const loader = new GLTFLoader();
    // Retain GLTFLoader's sampler, color-space, mipmap and texture-cache logic.
    loader.register(parser => ({
      name: "ArenaLosslessTextures",
      loadTexture(index) {
        const source = parser.json.textures[index].source;
        const image = result.images[source];
        if (!image) return null;
        const raw = Object.assign(new THREE.Loader(), {
          isKTX2Loader: true,
          parse(_: ArrayBuffer, done: (texture: THREE.Texture) => void) {
            const texture = new THREE.DataTexture(image.pixels, image.width, image.height);
            texture.needsUpdate = true;
            done(texture);
          },
        });
        return parser.loadTextureImage(index, source, raw);
      },
    }));
    const model = await loader.parseAsync(result.glb, "");
    window.dispatchEvent?.(new CustomEvent("arena:model", {
      detail: { start, bytes: result.transfer, ms: result.unpackMs },
    }));
    return model;
  } catch {
    return undefined;
  }
}
