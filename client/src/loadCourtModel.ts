import { Asset } from "expo-asset";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { isLowQualityMode, subscribeGraphicsQuality } from "./graphicsQuality";

const loader = new GLTFLoader();

// Parsed models are kept for the lifetime of the page. Each caller gets its own copy, so a game
// can freely restyle or animate its copy, and re-entering (or pre-warming) a game skips the
// download, the GLB parse, and the texture decode.
const cache = new Map<number, Promise<THREE.Group>>();

// Low Quality (Data Saver): models whose games already draw a lightweight procedural fallback
// while the model is missing. For these, Low mode never downloads or parses the .glb; the load
// simply waits, so the game keeps showing its fallback. If the player switches back to High,
// the waiting loads continue and the detailed models appear.
//
// Other games only render once their .glb models arrive (no fallback), so their models always
// load; Low mode still saves GPU work there through the shared renderer guard.
const LOW_QUALITY_SKIPPED_MODELS = new Set([
  // Penalty Kings: primitive goal, ball, players and stadium are drawn until the models load.
  "penalty-goal",
  "penalty-ball",
  "penalty-players",
  "penalty-stadium",
  // Strike Zone: lathe-turned pins and the procedural ball are drawn until the models load.
  "strike-zone-pin",
  "strike-zone-ball",
  // Strike Zone: the alley .glb is extra dressing laid over the procedural lanes.
  "strike-zone-alley",
  // Fast Hoops: "court" is deliberately NOT skipped. CourtWorld waits on Promise.all of
  // ball, court, hoop and backboard, so holding back court.glb would also hide the ball,
  // hoop and backboard.
  // Fast Hoops / Bullseye arena dressing: spotlights, trusses, crowd and scoreboard bodies are
  // optional decoration that simply stays hidden until loaded.
  "spotlight",
  "truss",
  "spectator",
  "scoreboard",
]);

function modelName(moduleId: number): string {
  try {
    const asset = Asset.fromModule(moduleId);
    // On web, Metro turns a .glb import/require into a plain URL string, and the asset
    // name is then the whole hashed file name. Normalise either source down to the bare
    // model name, e.g. "/assets/assets/models/penalty-goal.<hash>.glb" -> "penalty-goal".
    const source = asset.name || asset.uri || "";
    const file = source.split(/[?#]/)[0].split("/").pop() ?? "";
    const parts = file.split(".");
    if (parts.length >= 3 && /^[0-9a-f]{8,}$/i.test(parts[parts.length - 2])) {
      return parts.slice(0, -2).join(".");
    }
    return parts.length >= 2 ? parts.slice(0, -1).join(".") : file;
  } catch {
    return "";
  }
}

/** Resolves once Low mode ends (immediately when High is active). */
function whenHighQuality(): Promise<void> {
  if (!isLowQualityMode()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = subscribeGraphicsQuality(() => {
      if (!isLowQualityMode()) {
        unsubscribe();
        resolve();
      }
    });
  });
}

async function parseCourtModel(moduleId: number): Promise<THREE.Group> {
  if (isLowQualityMode() && LOW_QUALITY_SKIPPED_MODELS.has(modelName(moduleId))) {
    await whenHighQuality();
  }
  const asset = Asset.fromModule(moduleId);
  await asset.downloadAsync();
  const uri = asset.localUri ?? asset.uri;
  const gltf = await loader.loadAsync(uri);
  gltf.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) {
      return;
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      const standard = material as THREE.MeshStandardMaterial;
      if (standard.map) {
        standard.map.colorSpace = THREE.SRGBColorSpace;
      }
      if (mesh.name === "Ball" && standard.isMeshStandardMaterial) {
        standard.roughness = 0.52;
        standard.metalness = 0;
        standard.emissive = new THREE.Color("#4a1c08");
        standard.emissiveIntensity = 0.18;
        if (standard.normalMap) {
          standard.normalScale = new THREE.Vector2(0.55, 0.55);
        }
      }
      if (material.transparent) {
        material.depthWrite = false;
        material.opacity = Math.min(material.opacity, 0.28);
      }
    }
  });
  return gltf.scene;
}

/**
 * Copy a cached model so callers can mutate it exactly as if it had just been loaded.
 * Geometry and materials are copied (games edit both); textures stay shared, which keeps
 * the GPU upload from being repeated.
 */
function cloneForCaller(source: THREE.Group): THREE.Group {
  const copy = source.clone(true);
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const materials = new Map<THREE.Material, THREE.Material>();
  const ownMaterial = (material: THREE.Material) => {
    let own = materials.get(material);
    if (!own) {
      own = material.clone();
      materials.set(material, own);
    }
    return own;
  };
  copy.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) {
      return;
    }
    if (mesh.geometry) {
      let geometry = geometries.get(mesh.geometry);
      if (!geometry) {
        geometry = mesh.geometry.clone();
        geometries.set(mesh.geometry, geometry);
      }
      mesh.geometry = geometry;
    }
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(ownMaterial) : ownMaterial(mesh.material);
  });
  return copy;
}

function cachedModel(moduleId: number): Promise<THREE.Group> {
  let pending = cache.get(moduleId);
  if (!pending) {
    pending = parseCourtModel(moduleId);
    cache.set(moduleId, pending);
    pending.catch(() => {
      // A failed download must not be remembered as a permanent failure.
      if (cache.get(moduleId) === pending) {
        cache.delete(moduleId);
      }
    });
  }
  return pending;
}

// A warm-up has no scene to mount. Keep the original private and skip cloning its materials.
export async function preloadCourtModel(moduleId: number): Promise<void> {
  await cachedModel(moduleId);
}

export async function loadCourtModel(moduleId: number): Promise<THREE.Group> {
  return cloneForCaller(await cachedModel(moduleId));
}
