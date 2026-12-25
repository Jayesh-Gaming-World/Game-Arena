import { loadPackedModel } from "./packedModels";
import { Asset } from "expo-asset";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { getGraphicsQuality, isLowQualityMode, subscribeGraphicsQuality } from "./graphicsQuality";
import { MEDIUM_MODELS } from "./mediumModels";
import { isModelSkipped } from "./modelSkip";
import { LOW_MODELS } from "./lowModels";

const loader = new GLTFLoader();

// Parsed models are kept for the lifetime of the page. Each caller gets its own copy, so a game
// can freely restyle or animate its copy, and re-entering (or pre-warming) a game skips the
// download, the GLB parse, and the texture decode.
const cache = new Map<number, Promise<THREE.Group>>();

// Low Quality (Data Saver): the models listed in modelSkip.ts are never downloaded or parsed in
// Low mode; the load simply waits, so the game keeps showing its procedural fallback. If the
// player switches back to High, the waiting loads continue and the detailed models appear.
//
// Other games only render once their .glb models arrive (no fallback), so Low mode loads the
// small copies listed in lowModels.ts instead. A game already open keeps what it has loaded.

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

/** False when the current quality mode never downloads this model, so nothing should wait for it. */
export function willLoadModel(moduleId: number): boolean {
  return !isModelSkipped(modelName(moduleId), isLowQualityMode());
}

/** Resolves once Low mode ends (immediately in High or Medium). */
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

function variantOf(fullModel: number): number {
  const quality = getGraphicsQuality();
  const variants = quality === "low" ? LOW_MODELS : quality === "medium" ? MEDIUM_MODELS : null;
  return variants?.get(fullModel) ?? fullModel;
}

async function parseCourtModel(moduleId: number): Promise<THREE.Group> {
  if (!willLoadModel(moduleId)) {
    await whenHighQuality();
    // Leaving Low for Medium: hand back the Medium copy, and do not keep it under the full id.
    if (variantOf(moduleId) !== moduleId) {
      cache.delete(moduleId);
      return fetchCourtModel(moduleId);
    }
  }
  const asset = Asset.fromModule(moduleId);
  await asset.downloadAsync();
  const uri = asset.localUri ?? asset.uri;
  const gltf = await loadPackedModel(uri) ?? await loader.loadAsync(uri);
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

/** Download and parse a model into the cache without making a copy of it. */
export function fetchCourtModel(fullModel: number): Promise<THREE.Group> {
  // Low (Data Saver) and Medium fetch their smaller copy where there is one.
  const moduleId = variantOf(fullModel);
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

export async function loadCourtModel(moduleId: number): Promise<THREE.Group> {
  return cloneForCaller(await fetchCourtModel(moduleId));
}
