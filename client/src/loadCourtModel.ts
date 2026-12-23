import { Asset } from "expo-asset";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const loader = new GLTFLoader();

export async function loadCourtModel(moduleId: number): Promise<THREE.Group> {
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
