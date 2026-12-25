import { createContext, createElement, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useThree } from "@react-three/fiber";
import * as T from "three";
import { useModel } from "../ArenaLights";
import { useGraphicsQuality } from "../graphicsQuality";
import { rope } from "./match";

const batModel = require("../../assets/models/cricket-bat.glb") as number;
const ballModel = require("../../assets/models/cricket-ball.glb") as number;
const wicketModel = require("../../assets/models/cricket-wicket.glb") as number;
const floodlightModel = require("../../assets/models/cricket-floodlight.glb") as number;
const ropeModel = require("../../assets/models/cricket-rope.glb") as number;
const playerModel = require("../../assets/models/cricket-player.glb") as number;

/** Night-match reflections: a dusk sky with bright floodlight panels, baked into an environment map. */
export function useStadiumEnvironment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    let target: T.WebGLRenderTarget | null = null;
    try {
      const studio = new T.Scene();
      studio.background = new T.Color("#0b1633");
      const panel = (color: string, strength: number, w: number, h: number, x: number, y: number, z: number) => {
        const mesh = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({
          color: new T.Color(color).multiplyScalar(strength), side: T.DoubleSide,
        }));
        mesh.position.set(x, y, z);
        mesh.lookAt(0, 0, 0);
        studio.add(mesh);
      };
      panel("#9fbcff", 0.9, 30, 30, 0, 14, 0);
      panel("#ffc79a", 0.55, 40, 6, 0, 1.5, -20);
      panel("#8fb0e8", 0.45, 40, 6, 0, 1.5, 20);
      for (let i = 0; i < 6; i++) {
        const a = (i + 0.5) * Math.PI / 3;
        panel("#fff8ea", 5.5, 4, 2.2, Math.sin(a) * 16, 9, Math.cos(a) * 16);
      }
      const pmrem = new T.PMREMGenerator(gl);
      target = pmrem.fromScene(studio, 0.04);
      pmrem.dispose();
      scene.environment = target.texture;
    } catch {
      // Without float render targets the ground is simply lit by its floodlights.
    }
    return () => {
      scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene]);
}

function tune(root: T.Object3D, env: number, glow: Record<string, number> = {}, cast = false) {
  root.traverse((object) => {
    const mesh = object as T.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = cast;
    mesh.receiveShadow = false;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      const std = material as T.MeshStandardMaterial;
      if (!std.isMeshStandardMaterial) continue;
      std.envMapIntensity = env;
      const boost = glow[std.name];
      if (boost !== undefined) {
        std.emissive.copy(std.color);
        std.emissiveIntensity = boost;
      }
    }
  });
}

/** English willow bat from Blender; hangs down -Y from the grip, matching the old block bat. */
export function BatModel() {
  const model = useModel(batModel);
  useMemo(() => { if (model) tune(model, 0.95, {}, true); }, [model]);
  return model ? <primitive object={model}/> : null;
}

/** Glossy crimson leather ball with a raised stitched seam. */
export function BallModel() {
  const model = useModel(ballModel);
  useMemo(() => { if (model) tune(model, 1.2, {}, true); }, [model]);
  return model ? <primitive object={model}/> : null;
}

/**
 * One Blender wicket. The stumps stay put; the "Bails" node is handed to the caller so the
 * existing wicket-break animation can still knock the LED bails flying.
 */
export function WicketModel({onBails}:{onBails:(bails:T.Object3D|null)=>void}) {
  const model = useModel(wicketModel);
  useMemo(() => {
    if (model) tune(model, 1, {StumpLED: 1.5, BailLED: 1.9}, true);
  }, [model]);
  useEffect(() => {
    onBails(model ? model.getObjectByName("Bails") ?? null : null);
    return () => onBails(null);
  }, [model, onBails]);
  return model ? <primitive object={model}/> : null;
}

/** Twisted white boundary rope ring. */
export function RopeModel() {
  const model = useModel(ropeModel);
  const { low } = useGraphicsQuality();
  useMemo(() => { if (model) tune(model, 0.7); }, [model]);
  // Low Quality never downloads the sculpted rope: a plain ring marks the same boundary.
  if (low) return <mesh rotation-x={Math.PI / 2} position-y={0.15}>
    <torusGeometry args={[rope, 0.16, 6, 128]}/>
    <meshStandardMaterial color="#e8eef8" roughness={0.8}/>
  </mesh>;
  return model ? <primitive object={model}/> : null;
}

/** Twelve lattice floodlight towers placed around the stands, lamp banks aimed at the square. */
export function FloodlightTowers() {
  const model = useModel(floodlightModel);
  const towers = useMemo(() => {
    if (!model) return [];
    tune(model, 0.9, {LampLens: 3.2, TowerLED: 2.2});
    return Array.from({length: 12}, (_, i) => {
      const clone = model.clone(true);
      const angle = (i + 0.5) * Math.PI / 6;
      clone.position.set(Math.sin(angle) * 77.5, 0, Math.cos(angle) * 77.5);
      // The lamp bank faces +Z in the exported model; turn it to face the middle.
      clone.rotation.y = angle + Math.PI;
      return clone;
    });
  }, [model]);
  return <>{towers.map((tower, i) => <primitive key={i} object={tower}/>)}</>;
}

type Library = { model: T.Group; material: (template: T.Material, color?: string) => T.Material } | null;
const PlayerLibrary = createContext<Library>(null);

/** Loads the Blender player parts once and hands out team-coloured copies of their materials. */
export function PlayerParts({children}:{children:ReactNode}) {
  const model = useModel(playerModel);
  const library = useMemo<Library>(() => {
    if (!model) return null;
    const cache = new Map<string, T.Material>();
    return {
      model,
      material(template, color) {
        const key = template.name + "|" + (color ?? "");
        let own = cache.get(key);
        if (!own) {
          own = template.clone();
          const std = own as T.MeshStandardMaterial;
          if (color) std.color.set(color);
          std.envMapIntensity = template.name === "Grille" ? 1.4 : 0.85;
          cache.set(key, own);
        }
        return own;
      },
    };
  }, [model]);
  return createElement(PlayerLibrary.Provider, {value: library}, children);
}

export type PartName = "Torso" | "Head" | "Cap" | "Helmet" | "Leg" | "Shoe" | "Pad" | "Arm" | "Upper" | "Fore" | "Glove" | "KeeperGlove";

/** One body part; geometry is shared between every player, colours are per kit. */
export function Part({name, kit, trim, skin, pants = kit}:{name:PartName; kit?:string; trim?:string; skin?:string; pants?:string}) {
  const library = useContext(PlayerLibrary);
  const object = useMemo(() => {
    const source = library?.model.getObjectByName(name);
    if (!library || !source) return null;
    const copy = source.clone(true);
    copy.position.set(0, 0, 0);
    const colors: Record<string, string | undefined> = {Kit: kit, Trim: trim, Skin: skin, Pants: pants};
    copy.traverse((node) => {
      const mesh = node as T.Mesh;
      if (!mesh.isMesh) return;
      const template = mesh.material as T.Material;
      mesh.material = library.material(template, colors[template.name]);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
    });
    return copy;
  }, [library, name, kit, trim, skin, pants]);
  return object ? createElement("primitive", {object}) : null;
}
