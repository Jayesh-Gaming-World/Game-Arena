import { Asset } from "expo-asset";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const loader = new GLTFLoader();

// Parsed models are kept for the lifetime of the page. Each caller gets its own copy, so a game
// can freely restyle or animate its copy, and re-entering (or pre-warming) a game skips the
// download, the GLB parse, and the texture decode.
const cache = new Map<number, Promise<THREE.Group>>();

async function parseCourtModel(moduleId: number): Promise<THREE.Group> {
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

export async function loadCourtModel(moduleId: number): Promise<THREE.Group> {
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
  return cloneForCaller(await pending);
}
