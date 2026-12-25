// Low Quality (Data Saver) trimming inside a 3D stage: no particle clouds or decorations tagged
// userData.lowHide, and no clearcoat, sheen, glass transmission or normal maps on materials.
// Everything changed is remembered and put back when the player returns to High.
import { useFrame, useThree } from "@react-three/fiber";
import { useRef } from "react";
import * as THREE from "three";
import { useGraphicsQuality } from "./graphicsQuality";

// Models and effects attach over time, so the scene is looked over again this often.
const EVERY_FRAMES = 20;

type Undo = () => void;

function trimMaterial(material: THREE.Material, undo: Map<object, Undo>) {
  if (undo.has(material)) return;
  const m = material as THREE.MeshPhysicalMaterial;
  if (!m.isMeshStandardMaterial) return;
  const { normalMap, clearcoat, sheen, iridescence, transmission, transparent, opacity } = m;
  m.normalMap = null;
  if (m.isMeshPhysicalMaterial) {
    m.clearcoat = 0;
    m.sheen = 0;
    m.iridescence = 0;
    if (transmission > 0) {
      m.transmission = 0;
      m.transparent = true;
      m.opacity = Math.min(opacity, 0.28);
    }
  }
  m.needsUpdate = true;
  undo.set(material, () => {
    m.normalMap = normalMap;
    if (m.isMeshPhysicalMaterial) Object.assign(m, { clearcoat, sheen, iridescence, transmission, transparent, opacity });
    m.needsUpdate = true;
  });
}

function hide(object: THREE.Object3D, undo: Map<object, Undo>) {
  if (undo.has(object)) return;
  // Layers, not `visible`: games toggle visibility themselves every frame.
  const mask = object.layers.mask;
  object.layers.disableAll();
  undo.set(object, () => {
    object.layers.mask = mask;
  });
}

/** Medium: half of each particle cloud, and shadow maps at half size (never under 512). */
function lighten(object: THREE.Object3D, undo: Map<object, Undo>) {
  if (undo.has(object)) return;
  const points = object as THREE.Points;
  if (points.isPoints && !object.userData.lowKeep) {
    const geometry = points.geometry;
    const count = geometry.getAttribute("position")?.count ?? 0;
    const { start, count: drawn } = geometry.drawRange;
    // Leave clouds that manage their own draw range alone.
    if (count < 2 || drawn !== Infinity) return;
    geometry.setDrawRange(start, Math.ceil(count / 2));
    undo.set(object, () => geometry.setDrawRange(start, drawn));
  }
  const shadow = (object as THREE.DirectionalLight).shadow;
  if (shadow?.mapSize && shadow.mapSize.width > 512) {
    const { width, height } = shadow.mapSize;
    const resize = (w: number, h: number) => {
      shadow.mapSize.set(w, h);
      shadow.map?.dispose();
      shadow.map = null;
    };
    resize(Math.max(512, width / 2), Math.max(512, height / 2));
    undo.set(object, () => resize(width, height));
  }
}

export function LowDetail() {
  const scene = useThree((state) => state.scene);
  const { low, medium } = useGraphicsQuality();
  const undo = useRef(new Map<object, Undo>()).current;
  const frame = useRef(0);
  const applied = useRef("high");
  useFrame(() => {
    const tier = low ? "low" : medium ? "medium" : "high";
    if (applied.current !== tier) {
      // Start from the flagship scene again before applying another tier.
      for (const restore of undo.values()) restore();
      undo.clear();
      applied.current = tier;
      frame.current = 0;
    }
    if (tier === "high" || frame.current++ % EVERY_FRAMES) return;
    scene.traverse((object) => {
      if (tier === "medium") {
        lighten(object, undo);
        return;
      }
      if (object.userData.lowHide) object.traverse((child) => hide(child, undo));
      else if ((object as THREE.Points).isPoints && !object.userData.lowKeep) hide(object, undo);
      const material = (object as THREE.Mesh).material;
      if (!material) return;
      for (const each of Array.isArray(material) ? material : [material]) trimMaterial(each, undo);
    });
  });
  return null;
}
