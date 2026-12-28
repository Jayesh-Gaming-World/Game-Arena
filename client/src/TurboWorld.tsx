import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import carModel from "../assets/models/turbo-car.glb";
import sceneryModel from "../assets/models/turbo-scenery.glb";
import trafficModel from "../assets/models/turbo-traffic.glb";
import { loadCourtModel } from "./loadCourtModel";
import { frameSteps, INTRO_ROAD_SPEED, isContinuousVisibleSoloTimer, playFrame, WHEEL_RADIUS, wheelGroundSpeed, type Game, type GameEvent, type Input, type Phase, type Vehicle, type VehicleKind } from "./turbo";
import { rivalOpacity, type RivalTrack } from "./turboRival";
import { flameMaterial, glowMaterial, TRACK_ATMOSPHERE, landMaterial, roadMaterial, seaMaterial, shadowMaterial, sharedUniforms, skyMaterial, smokeMaterial, SUN_DIR, type Shared } from "./turboShaders";

import { DEFAULT_TURBO_TRACK, type TurboTrackId } from "./turboTracks";

const PAINTS = ["#d9dde6", "#14171f", "#1b4f9c", "#f2a511", "#0f6b5c", "#7a2a86"];
const KINDS: Record<VehicleKind, string> = { sedan: "TrafficSedan", suv: "TrafficSuv", truck: "TrafficTruck", coupe: "TrafficCoupe" };
const WHEELS = ["FL", "FR", "RL", "RR"];
const MAX_PARTICLES = 260;
const STREAKS = 70;
const VISIBLE = 300;

type Particle = { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; total: number; size: number; grow: number; color: THREE.Color };
type Models = { car: THREE.Group; traffic: THREE.Group; scenery: THREE.Group };

/** A repeating roadside prop: it stays fixed to the ground while the car drives past. */
type Prop = { offset: number; x: number; y: number; scale: number; turn: number };

function rand(seed: number) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

function scatter(seed: number, count: number, length: number, place: (r: () => number) => Omit<Prop, "offset">): Prop[] {
  const r = rand(seed);
  return Array.from({ length: count }, (_, i) => ({ offset: ((i + r() * 0.7) * length) / count, ...place(r) }));
}

/** Draws one model many times along the road with instancing. */
function Roadside({ source, props, length, game, shared, geometry, material, shadows }: {
  source?: THREE.Object3D;
  geometry?: THREE.BufferGeometry;
  material?: THREE.Material;
  props: Prop[];
  length: number;
  game: Game;
  shared: Shared;
  /** Whether this prop casts and receives the sun shadow. */
  shadows?: boolean;
}) {
  const parts = useMemo(() => {
    if (!source) return [{ geometry: geometry!, material: material! }];
    const found: { geometry: THREE.BufferGeometry; material: THREE.Material }[] = [];
    source.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(source.matrixWorld).invert();
    source.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const local = mesh.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld));
      found.push({ geometry: local, material: mesh.material as THREE.Material });
    });
    return found;
  }, [source, geometry, material]);
  useEffect(() => () => {
    if (source) parts.forEach((part) => part.geometry.dispose());
  }, [parts, source]);
  const meshes = useRef<(THREE.InstancedMesh | null)[]>([]);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useFrame(() => {
    const travel = shared.uTravel.value;
    const bend = shared.uBend.value;
    let count = 0;
    for (const prop of props) {
      // metres ahead of the car, wrapping back to the horizon once passed
      const ahead = ((((prop.offset - travel + 25) % length) + length) % length) - 25;
      if (ahead > VISIBLE) continue;
      const d = Math.max(ahead, 0);
      dummy.position.set(prop.x + bend * d * d, prop.y, -ahead);
      dummy.rotation.set(0, prop.turn - 2 * bend * d, 0);
      dummy.scale.setScalar(prop.scale);
      dummy.updateMatrix();
      for (const mesh of meshes.current) mesh?.setMatrixAt(count, dummy.matrix);
      count += 1;
    }
    for (const mesh of meshes.current) {
      if (!mesh) continue;
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <>
      {parts.map((part, index) => (
        <instancedMesh
          key={index}
          ref={(mesh) => {
            meshes.current[index] = mesh;
          }}
          args={[part.geometry, part.material, props.length]}
          frustumCulled={false}
          castShadow={shadows}
          receiveShadow={shadows}
        />
      ))}
    </>
  );
}

/** Layered far mountains. They sit on the horizon and never get closer. */
function Mountains({ material, track }: { material: THREE.Material; track: TurboTrackId }) {
  const layers = useMemo(() => {
    const build = (tint: string, seed: number, radius: number, from: number, to: number, height: number, base: number) => {
      const r = rand(seed);
      const haze = new THREE.Color(TRACK_ATMOSPHERE[track].haze);
      const peaks = Array.from({ length: 24 }, () => r());
      const steps = 140;
      const positions: number[] = [];
      const index: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const u = i / steps;
        const angle = from + (to - from) * u;
        const k = u * 22;
        const a = Math.floor(k);
        const t = k - a;
        let rough = peaks[a % 24] * (1 - t) + peaks[(a + 1) % 24] * t + Math.sin(u * 97 + seed) * 0.06 + Math.sin(u * 231) * 0.03;
        if (track === "desert") rough = Math.round(rough * 5) / 5;
        if (track === "neon") rough = peaks[Math.floor(k) % 24];
        const edge = Math.min(1, u * 5, (1 - u) * 5);
        const x = Math.sin(angle) * radius;
        const z = -Math.cos(angle) * radius;
        const top = base + Math.max(0.05, rough + Math.sin(u * 61 + seed) * 0.05) * height * edge;
        positions.push(x, -10, z, x, top * 0.34, z, x, top, z);
        if (i < steps) for (const k0 of [i * 3, i * 3 + 1]) index.push(k0, k0 + 3, k0 + 1, k0 + 1, k0 + 3, k0 + 4);
      }
      const geometry = new THREE.BufferGeometry();
      const rock = new THREE.Color(tint);
      const colors: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const shade = 0.82 + 0.34 * Math.abs(Math.sin(i * 0.9 + seed) * Math.sin(i * 0.31));
        const crest = track === "alpine" ? new THREE.Color("#f4faff").multiplyScalar(shade) : rock.clone().multiplyScalar(shade);
        for (const c of [haze, rock.clone().lerp(haze, 0.38), crest]) colors.push(c.r, c.g, c.b);
      }
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setIndex(index);
      return geometry;
    };
    if (track === "alpine") return [
      build("#68849e", 3, 520, -1.7, 0.4, 180, 19),
      build("#536c86", 11, 470, -1.8, -0.2, 110, 8),
      build("#536c86", 29, 540, 0.14, 1.7, 175, 13),
      build("#536a7f", 47, 430, 0.5, 1.6, 87, 5),
    ];
    if (track === "desert") return [
      build("#c17c50", 3, 520, -1.7, 0.0, 130, 6),
      build("#a95b3c", 11, 470, -1.8, -0.2, 84, 5),
      build("#c48754", 29, 540, 0.2, 1.7, 110, 8),
      build("#9a5035", 47, 430, 0.4, 1.6, 65, 2),
    ];
    if (track === "neon") return [
      build("#393a69", 3, 520, -1.8, 0.15, 140, 5),
      build("#17192e", 11, 470, -1.8, 0.0, 90, 8),
      build("#413157", 29, 540, 0.1, 1.7, 130, 10),
      build("#1c1c38", 47, 430, 0.05, 1.8, 86, 5),
    ];
    return [
      build("#6e2b5c", 3, 520, -1.7, -0.02, 92, 6),
      build("#48193f", 11, 470, -1.8, -0.2, 62, 2),
      build("#7a2c55", 29, 540, 0.34, 1.7, 46, 1),
      build("#451a3c", 47, 430, 0.5, 1.6, 26, -4),
    ];
  }, [track]);
  useEffect(() => () => layers.forEach((geometry) => geometry.dispose()), [layers]);
  return (
    <>
      {layers.map((geometry, i) => (
        <mesh key={i} geometry={geometry} material={material} frustumCulled={false} />
      ))}
    </>
  );
}

/** Procedural roadside silhouettes. Geometry is generated once per track, not per
 * frame or copy. All roadside elements follow the same bend/wrap as coastal props. */
function ScenicRoadside({ track, game, shared }: { track: Exclude<TurboTrackId, "coast">; game: Game; shared: Shared }) {
  const parts = useMemo(() => {
    const parts: { geometry: THREE.BufferGeometry; material: THREE.Material; props: Prop[] }[] = [];
    const solid = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true });
    const shape = (points: number[][], segments = 8) => new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(x, y)), segments);
    const sides = (seed: number, count: number, distance: number, spread: number, minScale: number, maxScale: number) =>
      scatter(seed, count, 360, (r) => ({ x: (r() < 0.5 ? -1 : 1) * (distance + r() * spread), y: -0.1, scale: minScale + r() * (maxScale - minScale), turn: r() * Math.PI * 2 }));
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, props: Prop[]) => parts.push({ geometry, material, props });
    if (track === "alpine") {
      const trees = sides(81, 56, 11.0, 15.0, 0.85, 1.65);
      add(new THREE.CylinderGeometry(0.14, 0.24, 2.7, 6).translate(0, 1.35, 0), solid("#6e5146"), trees);
      add(shape([[0, 1.0], [1.5, 1.0], [0.45, 2.6], [1.15, 2.55], [0.32, 3.95], [0.80, 3.9], [0, 5.9]]), solid("#174a48"), trees);
      add(shape([[0, 3.92], [0.79, 3.92], [0, 5.93]]).translate(0, 0.035, 0), solid("#e1f1ff"), trees);
      add(new THREE.DodecahedronGeometry(1.8, 0).scale(1.3, 0.7, 1).translate(0, 0.1, 0), solid("#bfced6"), sides(91, 26, 10, 22, 0.55, 1.35));
    } else if (track === "desert") {
      const mesas = sides(27, 27, 20, 35, 0.9, 1.8);
      const mesa = shape([[0, -4], [5.4, -4], [4, 2], [2.8, 4], [2.4, 7.5], [2.1, 8], [0, 8]], 7).scale(1, 1.25, 1);
      const position = mesa.getAttribute("position");
      const colors: number[] = [];
      for (let i = 0; i < position.count; i++) {
        const color = new THREE.Color(position.getY(i) > 7 ? "#eab16f" : position.getY(i) > 4 ? "#9b5035" : "#c47743");
        colors.push(color.r, color.g, color.b);
      }
      mesa.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      add(mesa, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }), mesas);
      const cactus = sides(53, 28, 10.3, 6, 0.65, 1.35);
      add(new THREE.CapsuleGeometry(0.27, 2.4, 3, 8).translate(0, 1.5, 0), solid("#477749"), cactus);
      add(new THREE.CapsuleGeometry(0.16, 0.95, 3, 8).rotateZ(Math.PI / 2).translate(0.42, 1.35, 0), solid("#477749"), cactus);
      add(new THREE.CapsuleGeometry(0.17, 1.1, 3, 8).translate(0.85, 1.8, 0), solid("#477749"), cactus);
      add(new THREE.DodecahedronGeometry(1.4, 0).scale(1.3, 0.55, 1).translate(0, 0.2, 0), solid("#a95d36"), sides(65, 23, 11, 15, 0.7, 1.3));
    } else {
      const blocks = sides(119, 34, 19, 35, 0.8, 1.45).map((prop) => ({ ...prop, turn: 0 }));
      const towers = sides(159, 24, 38, 44, 1.0, 1.8).map((prop) => ({ ...prop, turn: 0 }));
      // Tiny deterministic window grid texture; DataTexture works on web and native
      // without a DOM canvas or additional downloaded assets.
      const width = 32, height = 64;
      const pixels = new Uint8Array(width * height * 4);
      const r = rand(51);
      const hit = Array.from({ length: 8 * 16 }, () => r());
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const cell = hit[Math.floor(y / 4) * 8 + Math.floor(x / 4)];
        const lit = x % 4 !== 0 && y % 4 < 2 && cell > 0.32;
        const tint = cell > 0.78 ? [235, 105, 218] : [102, 201, 255];
        pixels.set(lit ? [...tint, 255] : [12, 18, 38, 255], i);
      }
      const windows = new THREE.DataTexture(pixels, width, height);
      windows.colorSpace = THREE.SRGBColorSpace;
      windows.magFilter = THREE.NearestFilter;
      windows.minFilter = THREE.NearestMipmapNearestFilter;
      windows.generateMipmaps = true;
      windows.needsUpdate = true;
      const facade = new THREE.MeshStandardMaterial({ map: windows, emissiveMap: windows, emissive: "#a1beff", emissiveIntensity: 0.95, color: "#a4b5cc", roughness: 0.75 });
      add(new THREE.BoxGeometry(7.5, 18, 7).translate(0, 9, 0), facade, blocks);
      add(new THREE.BoxGeometry(5.5, 32, 5.5).translate(0, 16, 0), facade, towers);
      add(new THREE.BoxGeometry(7.7, 0.22, 7.2).translate(0, 18, 0), new THREE.MeshBasicMaterial({ color: "#ff4dc9" }), blocks);
      add(new THREE.BoxGeometry(5.65, 0.3, 5.65).translate(0, 32, 0), new THREE.MeshBasicMaterial({ color: "#38dbff" }), towers);
      const signs = sides(31, 16, 12.5, 2, 0.9, 1.1).map((p) => ({ ...p, turn: 0 }));
      add(new THREE.BoxGeometry(0.18, 4.4, 0.35).translate(0, 2.2, 0), solid("#242539"), signs);
      add(new THREE.BoxGeometry(0.28, 2.5, 1.5).translate(0, 4.2, 0), new THREE.MeshBasicMaterial({ color: "#f754d5" }), signs);
      add(new THREE.BoxGeometry(0.3, 1.8, 0.98).translate(0, 4.2, 0), new THREE.MeshBasicMaterial({ color: "#342b66" }), signs);
    }
    return parts;
  }, [track]);
  useEffect(() => () => {
    const materials = new Set(parts.map((part) => part.material));
    parts.forEach((part) => part.geometry.dispose());
    materials.forEach((material) => {
      const map = (material as THREE.MeshStandardMaterial).map;
      map?.dispose();
      material.dispose();
    });
  }, [parts]);
  return <>{parts.map((part, i) => <Roadside key={i} {...part} length={360} game={game} shared={shared} />)}</>;
}

function prepare(model: THREE.Group, envIntensity: number) {
  model.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const material = mesh.material as THREE.MeshStandardMaterial;
    material.envMapIntensity = envIntensity;
    for (const map of [material.map, material.normalMap, material.roughnessMap]) if (map) map.anisotropy = 8;
    // Clearcoat paint and glass pick up the long sunset highlights, like the Hyper Puck lacquer.
    // keep lamps saturated under filmic tone mapping instead of clipping towards white
    if (material.name.startsWith("TailLight") || material.name.startsWith("TailGlow")) {
      material.color.set("#4a0000");
      material.emissive.set("#ff0500");
      material.emissiveIntensity = 1.7;
    }
    if (material.name.startsWith("Neon")) material.emissiveIntensity *= 0.45;
    if (material.name === "CarGlass") {
      // the loader assumes faint glass; the cockpit wants a proper smoked tint
      material.opacity = 0.76;
      material.roughness = 0.32;
      (material as THREE.MeshPhysicalMaterial).clearcoatRoughness = 0.36;
      material.envMapIntensity = envIntensity * 1.8;
      mesh.castShadow = false;
    }
    if (material.name.startsWith("Carbon")) material.envMapIntensity = envIntensity * 1.3;
    const physical = material as THREE.MeshPhysicalMaterial;
    if (physical.isMeshPhysicalMaterial && material.name.startsWith("Paint")) {
      physical.clearcoat = 1;
      physical.clearcoatRoughness = 0.32;
      physical.roughness = Math.max(physical.roughness, 0.4);
      physical.envMapIntensity = envIntensity * 0.9;
    }
  });
  return model;
}

/** A copy of a traffic model with its own paint colour. */
function paintCopy(source: THREE.Object3D, paint: number) {
  const copy = source.clone(true);
  const made = new Map<THREE.Material, THREE.Material>();
  copy.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const material = mesh.material as THREE.MeshStandardMaterial;
    if (!material.name.startsWith("Paint")) return;
    let own = made.get(material) as THREE.MeshStandardMaterial | undefined;
    if (!own) {
      own = material.clone();
      own.color.set(PAINTS[paint % PAINTS.length]);
      made.set(material, own);
    }
    mesh.material = own;
  });
  return copy;
}

/** Paints the player's car, or puts back the colour the model came with. */
function paintCar(car: THREE.Group, paint: string | null) {
  car.traverse((object) => {
    const material = (object as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!material?.name?.startsWith("Paint")) return;
    material.userData.factoryPaint ??= material.color.getHex();
    if (paint) material.color.set(paint);
    else material.color.setHex(material.userData.factoryPaint);
  });
}

const RIVAL_PAINT = "#0a7dff";
const TAG_SIZE = { width: 256, height: 96 };

type RivalCar = { node: THREE.Group; tag: THREE.Sprite | null; flame: THREE.Mesh; solid: { material: THREE.Material; opacity: number }[]; extras: THREE.Object3D[]; dispose: () => void };

/** The rival drives the same model in its own colour. Every material is a copy so it can fade. */
function buildRival(source: THREE.Group, shadowMaterial: THREE.Material, glow: THREE.BufferGeometry, flameMaterial: THREE.Material, tailMaterial: THREE.Material): RivalCar {
  const node = new THREE.Group();
  const body = source.clone(true);
  const made = new Map<THREE.Material, THREE.Material>();
  body.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const material = mesh.material as THREE.MeshStandardMaterial;
    let own = made.get(material) as THREE.MeshStandardMaterial | undefined;
    if (!own) {
      own = material.clone();
      if (material.name.startsWith("Paint")) {
        own.color.set(RIVAL_PAINT);
        // The orange sunset swallows blue paint, so it carries some of its own light.
        own.emissive.set(RIVAL_PAINT);
        own.emissiveIntensity = 0.5;
        own.metalness = 0.2;
      }
      made.set(material, own);
    }
    mesh.material = own;
  });
  const solid = [...made.values()].map((material) => ({ material, opacity: material.transparent ? material.opacity : 1 }));
  for (const { material } of solid) material.transparent = true;
  const ground = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const shadow = new THREE.Mesh(ground, shadowMaterial);
  shadow.position.y = 0.03;
  shadow.scale.set(3.1, 1, 5.6);
  const extras: THREE.Object3D[] = [shadow];
  for (const x of [-0.55, 0.55]) {
    const tail = new THREE.Mesh(glow, tailMaterial);
    tail.position.set(x, 0.7, 2.42);
    tail.scale.setScalar(0.26);
    extras.push(tail);
  }
  const flame = new THREE.Mesh(glow, flameMaterial);
  flame.position.set(0, 0.445, 2.6);
  flame.scale.setScalar(0.6);
  node.add(body, ...extras, flame);

  // A floating name tag. Native builds have no 2D canvas, so they rely on the paint and the HUD.
  let tag: THREE.Sprite | null = null;
  let texture: THREE.CanvasTexture | null = null;
  const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
  const pen = canvas?.getContext?.("2d");
  if (canvas && pen) {
    canvas.width = TAG_SIZE.width;
    canvas.height = TAG_SIZE.height;
    pen.fillStyle = "rgba(8, 28, 48, 0.88)";
    pen.strokeStyle = "#7fe3ff";
    pen.lineWidth = 6;
    pen.beginPath();
    pen.roundRect(4, 4, 248, 64, 18);
    pen.fill();
    pen.stroke();
    pen.fillStyle = "#7fe3ff";
    pen.beginPath();
    pen.moveTo(112, 72);
    pen.lineTo(144, 72);
    pen.lineTo(128, 92);
    pen.fill();
    pen.font = "900 44px Inter, Arial, sans-serif";
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillStyle = "#ffffff";
    pen.fillText("RIVAL", 128, 38);
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    tag.center.set(0.5, 0);
    tag.renderOrder = 5; // Over the traffic, so the rival is easy to find.
    node.add(tag);
  }
  return {
    node,
    tag,
    flame,
    solid,
    extras,
    dispose: () => {
      node.removeFromParent();
      ground.dispose();
      texture?.dispose();
      tag?.material.dispose();
      for (const { material } of solid) material.dispose();
    },
  };
}

export function TurboWorld({ game, input, paused, rival, paint = null, track = DEFAULT_TURBO_TRACK, onEvents, webSessionActive, onReady }: { game: Game; input: Input; paused: boolean; rival?: RivalTrack; paint?: string | null; track?: TurboTrackId; onEvents: (events: GameEvent[]) => void; webSessionActive?: boolean; onReady?: () => void }) {
  // Park, pause and visibility transitions invalidate the preceding frame even if
  // the tab went hidden and visible again before the next animation callback.
  const previousWebPhase = useRef<Phase | null>(null);
  useLayoutEffect(() => {
    previousWebPhase.current = null;
  }, [paused, webSessionActive]);
  useLayoutEffect(() => {
    if (webSessionActive === undefined || typeof document === "undefined") return;
    const reset = () => { previousWebPhase.current = null; };
    document.addEventListener("visibilitychange", reset);
    return () => document.removeEventListener("visibilitychange", reset);
  }, [webSessionActive]);
  const { camera: baseCamera, gl, size, scene } = useThree();
  const camera = baseCamera as THREE.PerspectiveCamera;
  const [models, setModels] = useState<Models | null>(null);
  const readyFrames = useRef(0);
  const shared = useMemo(sharedUniforms, []);
  const atmosphere = TRACK_ATMOSPHERE[track];
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    shared.uTrack.value = atmosphere.index;
    shared.uHaze.value.set(atmosphere.haze);
    // Redraw the demand-rendered Medium/Low ready screen without remounting or
    // restarting its simulation. Changing scenery never changes game state.
    invalidate();
  }, [atmosphere, shared, invalidate]);

  const materials = useMemo(
    () => ({
      sky: skyMaterial(shared),
      sea: seaMaterial(shared),
      road: roadMaterial(shared),
      cliffs: landMaterial(shared, -1),
      shore: landMaterial(shared, 1),
      shadow: shadowMaterial(),
      smoke: smokeMaterial(),
      tail: glowMaterial("#ff2412", 0.8),
      lamp: glowMaterial("#ffc46a", 0.9),
      nitro: glowMaterial("#36a6ff", 0.9),
      flameGlow: glowMaterial("#ff8a22", 1.1),
      sun: glowMaterial("#ff9a3c", 0.55),
      flame: flameMaterial(shared),
      streak: new THREE.MeshBasicMaterial({ color: "#ffd9b0", transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }),
      spark: new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.92, depthWrite: false }),
      metal: new THREE.MeshStandardMaterial({ color: "#8d8a92", roughness: 0.35, metalness: 0.85 }),
      mountain: new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide }),
      pole: new THREE.MeshStandardMaterial({ color: "#2a2430", roughness: 0.5, metalness: 0.6 }),
    }),
    [shared],
  );

  const geometries = useMemo(() => {
    const strip = (x0: number, x1: number, columns: number) => {
      const plane = new THREE.PlaneGeometry(x1 - x0, 460, columns, 230);
      plane.rotateX(-Math.PI / 2);
      plane.translate((x0 + x1) / 2, 0, -200);
      return plane;
    };
    // guardrail: one 4 m piece with its post
    const rail = new THREE.BoxGeometry(0.09, 0.3, 4.15).translate(0, 0.72, 0);
    const post = new THREE.BoxGeometry(0.12, 0.8, 0.12).translate(0.07, 0.4, 0);
    const glow = new THREE.PlaneGeometry(1, 1);
    glow.scale(3.2, 3.2, 1);
    return { road: strip(-7.9, 7.9, 8), cliffs: strip(-1, 0, 48), shore: strip(0, 1, 20), rail, post, glow };
  }, []);

  const props = useMemo(
    () => ({
      rail: Array.from({ length: 80 }, (_, i) => ({ offset: i * 4, x: 8.2, y: 0, scale: 1, turn: 0 })),
      gantries: Array.from({ length: 3 }, (_, i) => ({ offset: i * 120 + 70, x: 0, y: 0, scale: 1, turn: 0 })),
      lamps: Array.from({ length: 8 }, (_, i) => ({ offset: i * 42 + 12, x: -8.7, y: 0, scale: 1, turn: 0 })),
      lampGlow: Array.from({ length: 8 }, (_, i) => ({ offset: i * 42 + 12, x: -7.17, y: 5.6, scale: 1, turn: 0 })),
      palmsLeft: scatter(5, 18, 360, (r) => ({ x: -9.4 - r() * 2.6, y: -0.1, scale: 0.85 + r() * 0.45, turn: r() * 6.28 })),
      palmsRight: scatter(9, 11, 360, (r) => ({ x: 9.3 + r() * 0.7, y: -0.1, scale: 0.75 + r() * 0.35, turn: r() * 6.28 })),
      bushesLeft: scatter(13, 70, 330, (r) => ({ x: -8.7 - r() * 3.4, y: -0.1, scale: 0.5 + r() * 0.9, turn: r() * 6.28 })),
      bushesRight: scatter(17, 45, 330, (r) => ({ x: 8.7 + r() * 1.3, y: -0.2, scale: 0.35 + r() * 0.55, turn: r() * 6.28 })),
      rocksA: scatter(19, 30, 340, (r) => ({ x: -10.5 - r() * 3, y: 0, scale: 0.5 + r() * 1.3, turn: r() * 6.28 })),
      rocksB: scatter(23, 24, 340, (r) => ({ x: -13 - r() * 4, y: 0.3, scale: 1 + r() * 2, turn: r() * 6.28 })),
      rocksSea: scatter(31, 14, 360, (r) => ({ x: 20 + r() * 34, y: -6.6, scale: 1.2 + r() * 3.4, turn: r() * 6.28 })),
    }),
    [],
  );

  const playerRef = useRef<THREE.Group>(null);
  const bodyRef = useRef<THREE.Group>(null);
  const flames = useRef<(THREE.Group | null)[]>([]);
  const trafficRoot = useRef<THREE.Group>(null);
  const rivalRoot = useRef<THREE.Group>(null);
  const rivalCar = useRef<RivalCar | null>(null);
  const pickupRoot = useRef<THREE.Group>(null);
  const particleMesh = useRef<THREE.InstancedMesh>(null);
  const streakMesh = useRef<THREE.InstancedMesh>(null);
  const smokeMesh = useRef<THREE.InstancedMesh>(null);
  const skyRef = useRef<THREE.Mesh>(null);
  const horizonRef = useRef<THREE.Group>(null);
  const particles = useRef<Particle[]>([]);
  const cars = useRef(new Map<number, { node: THREE.Group; key: string }>());
  const spare = useRef(new Map<string, THREE.Group[]>());
  const pickups = useRef(new Map<number, THREE.Group>());
  const shake = useRef(0);
  const clock = useRef(0);
  const idle = useRef(0);
  const view = useRef({ x: 0, fov: 0 });
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const hot = useMemo(() => new THREE.Color(), []);
  const sun = useRef<THREE.DirectionalLight>(null);
  const streaks = useMemo(() => {
    const r = rand(77);
    return Array.from({ length: STREAKS }, () => ({ angle: r() * Math.PI * 2, radius: 4 + r() * 7, z: r() * 40, length: 1.5 + r() * 3.5 }));
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([loadCourtModel(carModel), loadCourtModel(trafficModel), loadCourtModel(sceneryModel)]).then(([car, traffic, scenery]) => {
      if (alive) setModels({ car: prepare(car, 1.25), traffic: prepare(traffic, 1), scenery: prepare(scenery, 0.55) });
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const root = rivalRoot.current;
    if (!models || !rival || !root) return;
    const car = buildRival(models.car, materials.shadow, geometries.glow, materials.flameGlow, materials.tail);
    car.node.visible = false;
    root.add(car.node);
    rivalCar.current = car;
    return () => {
      rivalCar.current = null;
      car.dispose();
    };
  }, [models, rival, materials, geometries]);

  useEffect(() => {
    if (!models) return;
    paintCar(models.car, paint);
    // The idle Medium and Low start screen only draws when asked.
    invalidate();
  }, [models, paint, invalidate]);

  // Sunset reflections for the paint and glass, made from the same sky the player sees.
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = new THREE.Scene();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 24), skyMaterial(sharedUniforms()));
    const ground = new THREE.Mesh(new THREE.CircleGeometry(19, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#1a0f16" }));
    ground.position.y = -0.6;
    // soft boxes give the paint long highlights
    const box = (x: number, y: number, z: number, w: number, h: number, color: string) => {
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(3), side: THREE.DoubleSide }));
      panel.position.set(x, y, z);
      panel.lookAt(0, 0, 0);
      env.add(panel);
    };
    box(-9, 7, 5, 3, 9, "#ffb08a");
    box(10, 5, 7, 2, 8, "#a9b8ff");
    box(0, 12, 2, 10, 2, "#ffd9c0");
    env.add(sky, ground);
    const target = pmrem.fromScene(env, 0.02);
    scene.environment = target.texture;
    return () => {
      scene.environment = null;
      target.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);

  // Drag on the road to steer (a finger or a held mouse button).
  useEffect(() => {
    const element = gl.domElement as HTMLCanvasElement | undefined;
    if (!element?.addEventListener) return;
    let held: { id: number; from: number; car: number } | null = null;
    const down = (event: PointerEvent) => {
      event.preventDefault();
      held = { id: event.pointerId, from: event.clientX, car: game.x };
      input.targetX = game.x;
    };
    const move = (event: PointerEvent) => {
      if (!held || event.pointerId !== held.id) return;
      const width = element.getBoundingClientRect().width || 1;
      input.targetX = Math.max(-6.3, Math.min(6.3, held.car + ((event.clientX - held.from) / width) * 24));
    };
    const up = (event: PointerEvent) => {
      if (!held || event.pointerId !== held.id) return;
      held = null;
      input.targetX = null;
    };
    element.style.touchAction = "none";
    element.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      element.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [gl, game, input]);

  function emit(x: number, y: number, z: number, count: number, spread: number, size: number, life: number, colors: string[], drift = 0, grow = 0) {
    for (let i = 0; i < count && particles.current.length < MAX_PARTICLES; i += 1) {
      const total = life * (0.5 + Math.random() * 0.7);
      particles.current.push({
        x,
        y,
        z,
        vx: (Math.random() - 0.5) * spread,
        vy: Math.random() * spread * 0.6,
        vz: (Math.random() - 0.5) * spread + drift,
        life: total,
        total,
        size: size * (0.5 + Math.random()),
        grow,
        color: new THREE.Color(colors[Math.floor(Math.random() * colors.length)]),
      });
    }
  }

  function react(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "crash") {
        shake.current = 1;
        emit(event.x, 0.8, -2, 60, 14, 0.14, 0.9, ["#ffd36a", "#ff8a2a", "#ff4d1c", "#fff2c4"], 6);
        emit(event.x, 0.6, -1.6, 26, 4, 0.5, 1.4, ["#3a2c33", "#55444a"], 8, 1.6);
      }
      if (event.type === "scrape") emit(event.side * 7.4, 0.4, 0.6, 3, 5, 0.09, 0.35, ["#ffd36a", "#fff2c4"], 14);
      // a rush of sparks and wind sliced off the car that was skimmed past
      if (event.type === "near") emit((game.x + event.x) / 2, 0.75, -0.8, 16, 3.5, 0.06, 0.4, ["#eafaff", "#8ad8ff", "#ffd36a"], 16);
      if (event.type === "nitro") emit(game.x, 0.9, 0, 26, 7, 0.16, 0.6, ["#8ad8ff", "#36a6ff", "#eafaff"]);
    }
  }

  useFrame((state, delta) => {
    // Keep the frozen camera and effects as well as the race simulation. The
    // idle car can still animate while the pre-race stage is loading.
    if (paused && game.phase !== "ready") return;
    // Physics keeps the 1/30 s clamp; the countdown and wreck timers use real elapsed time.
    const { dt } = frameSteps(delta, paused);
    clock.current += dt;
    idle.current += Math.min(delta, 1 / 30);
    const webTimerActive = webSessionActive === true && !paused &&
      typeof document !== "undefined" && document.visibilityState === "visible";
    const continuousTimer = isContinuousVisibleSoloTimer(game, previousWebPhase.current, webTimerActive);
    if (!paused) playFrame(game, input, delta, continuousTimer);
    previousWebPhase.current = webTimerActive ? game.phase : null;
    if (game.events.length) {
      const events = game.events.splice(0);
      react(events);
      onEvents(events);
    }

    const driving = game.phase === "playing";
    shared.uTime.value = idle.current;
    // On the start screen the road rolls slowly so the scene is alive.
    if (game.phase === "ready") shared.uTravel.value += Math.min(delta, 1 / 30) * INTRO_ROAD_SPEED;
    else shared.uTravel.value = game.distance;
    const travel = shared.uTravel.value;
    const bend = 0.00018 * Math.sin(travel / 330) + 0.00009 * Math.sin(travel / 137);
    shared.uBend.value += (bend - shared.uBend.value) * Math.min(1, dt * 2 + 0.01);

    // ----- the player's car
    const player = playerRef.current;
    if (player) {
      const wreck = game.phase === "wrecking" || game.phase === "over" ? Math.min(1, Math.max(0, 1.8 - (game.phase === "over" ? 0 : game.timer)) / 1.1) : 0;
      player.position.set(game.x, 0, 0);
      player.rotation.set(0, -game.vx * 0.016 + wreck * wreck * 2.4, 0);
      player.visible = !(driving && game.safe > 0 && Math.floor(game.safe * 12) % 2 === 0);
      const body = bodyRef.current;
      if (body) {
        body.rotation.z = game.vx * 0.006;
        body.rotation.x = game.boosting ? 0.012 : input.brake && driving ? -0.012 : 0;
        body.position.y = game.speed > 1 ? Math.sin(clock.current * 41) * 0.006 : 0;
      }
      if (wreck > 0 && dt > 0) emit(game.x + (Math.random() - 0.5), 0.9, 0.6, 1, 1.6, 0.55, 1.5, ["#2c2228", "#4a3b42", "#6a5358"], 1, 2.2);
      for (const tag of WHEELS) {
        const wheel = player.getObjectByName(`PlayerWheel_${tag}`);
        if (!wheel) continue;
        wheel.rotation.order = "YXZ";
        // The start-screen road keeps rolling even while the race clock is paused, so match its clock.
        const wheelDt = game.phase === "ready" ? Math.min(delta, 1 / 30) : dt;
        wheel.rotation.x -= (wheelGroundSpeed(game.phase, game.speed) * wheelDt) / WHEEL_RADIUS;
        wheel.rotation.y = tag.startsWith("F") ? -game.vx * 0.025 : 0;
      }
    }
    flames.current.forEach((flame, i) => {
      if (!flame) return;
      flame.visible = game.boosting && driving;
      const flicker = 0.8 + Math.random() * 0.5;
      flame.scale.set(1, 1, flicker + (i % 2) * 0.08);
    });

    // ----- traffic
    const root = trafficRoot.current;
    if (root && models) {
      const live = new Set<number>();
      for (const car of game.traffic) {
        const ahead = car.s - game.distance;
        if (ahead > VISIBLE || ahead < -30) continue;
        live.add(car.id);
        let entry = cars.current.get(car.id);
        if (!entry) entry = adopt(car, root);
        if (!entry) continue;
        const d = Math.max(ahead, 0);
        const b = shared.uBend.value;
        const node = entry.node;
        node.position.set(car.x + b * d * d, 0, -ahead);
        const sideways = car.target !== car.lane && car.signal <= 0 ? Math.sign(car.target - car.lane) : 0;
        node.rotation.y = -2 * b * d - sideways * 0.09;
        const blinker = node.getObjectByName("blinker");
        if (blinker) {
          blinker.visible = car.target !== car.lane && Math.floor(clock.current * 6) % 2 === 0;
          blinker.position.x = Math.sign(car.target - car.lane) * 0.85;
        }
      }
      for (const [id, entry] of cars.current) {
        if (live.has(id)) continue;
        entry.node.visible = false;
        const list = spare.current.get(entry.key) ?? [];
        list.push(entry.node);
        spare.current.set(entry.key, list);
        cars.current.delete(id);
      }
    }

    // ----- the other player
    const other = rivalCar.current;
    const seen = rival?.advance(delta);
    if (other) {
      const ahead = seen ? seen.s - game.distance : 0;
      const opacity = seen ? seen.alpha * rivalOpacity(ahead, seen.x - game.x) : 0;
      other.node.visible = opacity > 0.01 && ahead < VISIBLE;
      if (seen && other.node.visible) {
        const d = Math.max(ahead, 0);
        const b = shared.uBend.value;
        other.node.position.set(seen.x + b * d * d, 0, -ahead);
        other.node.rotation.y = -2 * b * d - seen.vx * 0.016;
        for (const { material, opacity: full } of other.solid) material.opacity = full * opacity;
        for (const extra of other.extras) extra.visible = opacity > 0.5;
        other.flame.visible = seen.boost && !seen.wrecked && opacity > 0.5;
        for (const tag of WHEELS) {
          const wheel = other.node.getObjectByName(`PlayerWheel_${tag}`);
          if (!wheel) continue;
          wheel.rotation.order = "YXZ";
          wheel.rotation.x -= (seen.v * dt) / WHEEL_RADIUS;
        }
        if (other.tag) {
          // Keep the tag readable as the car gets smaller.
          const size = Math.min(9, 1.5 + d * 0.035);
          other.tag.scale.set(size, (size * TAG_SIZE.height) / TAG_SIZE.width, 1);
          other.tag.position.y = 1.5;
          other.tag.material.opacity = seen.alpha * (ahead < -1 ? 0 : 0.95);
        }
      }
    }

    // ----- nitro bottles
    const bottles = pickupRoot.current;
    const bottle = models?.scenery.getObjectByName("Nitro");
    if (bottles && bottle) {
      const live = new Set<number>();
      for (const item of game.pickups) {
        const ahead = item.s - game.distance;
        if (ahead > VISIBLE) continue;
        live.add(item.id);
        let node = pickups.current.get(item.id);
        if (!node) {
          node = new THREE.Group();
          const copy = bottle.clone(true);
          copy.position.set(0, -0.55, 0);
          const glow = new THREE.Mesh(geometries.glow, materials.nitro);
          glow.scale.setScalar(0.85);
          node.add(copy, glow);
          bottles.add(node);
          pickups.current.set(item.id, node);
        }
        const d = Math.max(ahead, 0);
        node.position.set(item.x + shared.uBend.value * d * d, 1.05 + Math.sin(clock.current * 4 + item.id) * 0.14, -ahead);
        node.rotation.y = clock.current * 3;
      }
      for (const [id, node] of pickups.current) {
        if (live.has(id)) continue;
        bottles.remove(node);
        pickups.current.delete(id);
      }
    }

    // ----- sparks and smoke
    const mesh = particleMesh.current;
    const smoke = smokeMesh.current;
    if (mesh && smoke) {
      particles.current = particles.current.filter((p) => (p.life -= dt) > 0);
      let i = 0;
      let puffs = 0;
      for (const p of particles.current) {
        p.x += p.vx * dt;
        p.y = Math.max(0.05, p.y + p.vy * dt);
        p.z += p.vz * dt;
        p.vy -= (p.grow ? -0.5 : 9) * dt;
        const age = 1 - p.life / p.total;
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(age * 5, age * 7, 0);
        dummy.scale.setScalar(p.grow ? p.size * (0.6 + age * p.grow) * (1 - age * age * age) * 1.5 : p.size * (1 - age));
        dummy.updateMatrix();
        if (p.grow) {
          smoke.setMatrixAt(puffs++, dummy.matrix);
          continue;
        }
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, hot.copy(p.color).multiplyScalar(2.4));
        i += 1;
      }
      mesh.count = i;
      smoke.count = puffs;
      smoke.instanceMatrix.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    // ----- speed lines
    const lines = streakMesh.current;
    if (lines) {
      const amount = driving ? Math.max(0, (game.speed - 52) / 34) : 0;
      lines.visible = amount > 0.05;
      materials.streak.opacity = Math.min(0.42, amount * 0.42);
      streaks.forEach((line, i) => {
        line.z += game.speed * dt * 1.4;
        if (line.z > 14) line.z -= 46;
        dummy.position.set(game.x * 0.7 + Math.cos(line.angle) * line.radius, 2.2 + Math.abs(Math.sin(line.angle)) * line.radius * 0.6, line.z - 24);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.018, 0.018, line.length * (0.5 + amount));
        dummy.updateMatrix();
        lines.setMatrixAt(i, dummy.matrix);
      });
      lines.instanceMatrix.needsUpdate = true;
    }

    // ----- camera: chase the car, pull wide on boost
    const aspect = state.size.width / Math.max(1, state.size.height);
    const boost = game.boosting ? 1 : 0;
    const base = aspect >= 1.2 ? 50 : Math.min(72, 50 + (1.2 - aspect) * 56);
    const fov = base + boost * 11 + Math.min(6, Math.max(0, game.speed - 40) * 0.2);
    view.current.fov += (fov - view.current.fov) * Math.min(1, dt * 4 + (view.current.fov ? 0 : 1));
    camera.fov = view.current.fov;
    shake.current = Math.max(0, shake.current - dt * 2.2);
    const jitter = shake.current * shake.current * 0.45 + (boost && !paused ? 0.018 : 0);
    if (game.phase === "ready") {
      // A slow look around the car before the start.
      const swing = Math.sin(idle.current * 0.22);
      camera.position.set(game.x - 4.6 + swing * 0.9, 1.75, 6.2);
      camera.lookAt(game.x + 0.4, 0.95, -2.2);
      view.current.x = game.x - 4.6;
    } else {
      const follow = game.phase === "countdown" ? Math.min(1, dt * 3) : Math.min(1, dt * 9);
      view.current.x += (game.x * 0.82 - view.current.x) * follow;
      const lift = game.phase === "countdown" ? Math.max(0, game.timer - 1.4) : 0;
      camera.position.set(view.current.x + (Math.random() - 0.5) * jitter, 3.15 + lift * 0.4 + (Math.random() - 0.5) * jitter, 8.1 - boost * 0.5 + lift);
      camera.lookAt(view.current.x * 0.9 + game.x * 0.1 + shared.uBend.value * 900, 1.05, -11);
    }
    camera.updateProjectionMatrix();
    const key = sun.current;
    if (key) {
      // the shadow box travels with the car
      key.position.set(game.x + 26, 26, -52);
      key.target.position.set(game.x, 0, -16);
      key.target.updateMatrixWorld();
    }
    skyRef.current?.position.copy(camera.position);
    horizonRef.current?.position.set(camera.position.x, 0, camera.position.z);
    // Do not stop at the fallback road: model preparation and attachment are
    // asynchronous even after the assets finish loading. Let several real
    // model-present frames draw before the web ready card may go idle.
    if (models && onReady && readyFrames.current < 4 && ++readyFrames.current === 4) onReady();
  });

  function adopt(car: Vehicle, parent: THREE.Group) {
    if (!models) return undefined;
    const key = `${car.kind}-${car.paint}`;
    let node = spare.current.get(key)?.pop();
    if (!node) {
      const source = models.traffic.getObjectByName(KINDS[car.kind]);
      if (!source) return undefined;
      node = new THREE.Group();
      const body = paintCopy(source, car.paint);
      body.position.set(0, 0, 0);
      const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), materials.shadow);
      shadow.position.y = 0.03;
      shadow.scale.set(2.9, 1, car.kind === "truck" ? 6.4 : 5.3);
      const rear = car.kind === "truck" ? 2.7 : 2.3;
      for (const side of [-0.55, 0.55]) {
        const glow = new THREE.Mesh(geometries.glow, materials.tail);
        glow.position.set(side * (car.kind === "truck" ? 1.5 : 1), car.kind === "suv" ? 1 : 0.82, rear);
        glow.scale.setScalar(0.3);
        node.add(glow);
      }
      const blinker = new THREE.Mesh(geometries.glow, materials.lamp);
      blinker.name = "blinker";
      blinker.position.set(0, 0.95, rear);
      blinker.scale.setScalar(0.45);
      blinker.visible = false;
      node.add(body, shadow, blinker);
      parent.add(node);
    }
    node.visible = true;
    const entry = { node, key };
    cars.current.set(car.id, entry);
    return entry;
  }

  const scenery = models?.scenery;
  const part = (name: string) => scenery?.getObjectByName(name);

  return (
    <>
      <color attach="background" args={[atmosphere.sky]} />
      <fog attach="fog" args={[atmosphere.haze, 80, 360]} />
      <hemisphereLight args={[atmosphere.ambient, track === "coast" ? "#3a1626" : atmosphere.ground, 0.95]} />
      <directionalLight
        ref={sun}
        position={[26, 26, -52]}
        intensity={2.9}
        color={atmosphere.light}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-24}
        shadow-camera-right={24}
        shadow-camera-top={30}
        shadow-camera-bottom={-30}
        shadow-camera-near={5}
        shadow-camera-far={140}
        shadow-bias={-0.0004}
        shadow-normalBias={0.035}
        shadow-radius={3}
      />
      <directionalLight position={[-6, 8, 10]} intensity={1.2} color={atmosphere.fill} />
      <directionalLight position={[10, 4, 2]} intensity={0.9} color={atmosphere.rim} />
      <directionalLight position={[0, 3, -14]} intensity={0.55} color={track === "coast" ? "#ff7a4a" : atmosphere.rim} />

      <mesh ref={skyRef} material={materials.sky} renderOrder={-2} frustumCulled={false}>
        <sphereGeometry args={[700, 48, 32]} />
      </mesh>
      <group ref={horizonRef}>
        <Mountains material={materials.mountain} track={track} />
        {track === "coast" ? <mesh material={materials.sun} position={[SUN_DIR.x * 400, SUN_DIR.y * 400, SUN_DIR.z * 400]} scale={[150, 120, 1]} frustumCulled={false}>
          <planeGeometry args={[1, 1]} />
        </mesh> : null}
      </group>
      {track === "coast" ? (
        <mesh key="sea" rotation={[-Math.PI / 2, 0, 0]} position={[0, -6, -250]} material={materials.sea}>
          <planeGeometry args={[1100, 760]} />
        </mesh>
      ) : (
        <mesh key="ground" rotation={[-Math.PI / 2, 0, 0]} position={[0, -6, -250]}>
          <planeGeometry args={[1100, 760]} />
          <meshBasicMaterial color={atmosphere.ground} />
        </mesh>
      )}
      <mesh geometry={geometries.road} material={materials.road} frustumCulled={false} receiveShadow />
      <mesh geometry={geometries.cliffs} material={materials.cliffs} frustumCulled={false} />
      <mesh geometry={geometries.shore} material={materials.shore} frustumCulled={false} />

      {part("Guardrail") ? (
        <Roadside source={part("Guardrail")} props={props.rail} length={320} game={game} shared={shared} shadows />
      ) : (
        <>
          <Roadside geometry={geometries.rail} material={materials.metal} props={props.rail} length={320} game={game} shared={shared} />
          <Roadside geometry={geometries.post} material={materials.pole} props={props.rail} length={320} game={game} shared={shared} />
        </>
      )}
      {part("Gantry") ? <Roadside source={part("Gantry")} props={props.gantries} length={360} game={game} shared={shared} shadows /> : null}
      {part("StreetLamp") ? <Roadside source={part("StreetLamp")} props={props.lamps} length={336} game={game} shared={shared} shadows /> : null}
      <Roadside geometry={geometries.glow} material={materials.lamp} props={props.lampGlow} length={336} game={game} shared={shared} />
      {track !== "coast" ? <ScenicRoadside key={track} track={track} game={game} shared={shared} /> : models ? (
        <>
          <Roadside source={part("Palm")} props={props.palmsLeft} length={360} game={game} shared={shared} shadows />
          <Roadside source={part("Palm")} props={props.palmsRight} length={360} game={game} shared={shared} shadows />
          <Roadside source={part("Bush")} props={props.bushesLeft} length={330} game={game} shared={shared} />
          <Roadside source={part("Bush")} props={props.bushesRight} length={330} game={game} shared={shared} />
          <Roadside source={part("RockA")} props={props.rocksA} length={340} game={game} shared={shared} />
          <Roadside source={part("RockB")} props={props.rocksB} length={340} game={game} shared={shared} />
          <Roadside source={part("RockC")} props={props.rocksSea} length={360} game={game} shared={shared} />
        </>
      ) : null}

      <group ref={playerRef}>
        <group ref={bodyRef}>
          {models ? <primitive object={models.car} /> : null}
          {[-0.36, -0.19, 0.19, 0.36].map((x, i) => (
            <group
              key={x}
              position={[x, 0.445, 2.41]}
              visible={false}
              ref={(node) => {
                flames.current[i] = node;
              }}
            >
              <mesh material={materials.flame} position={[0, 0, 0.55]} rotation={[Math.PI / 2, 0, 0]}>
                <coneGeometry args={[0.15, 1.45, 20, 10, true]} />
              </mesh>
              <mesh geometry={geometries.glow} material={materials.flameGlow} scale={0.34} />
            </group>
          ))}
          {[-0.55, 0.55].map((x) => (
            <mesh key={x} geometry={geometries.glow} material={materials.tail} position={[x, 0.7, 2.42]} scale={0.26} />
          ))}
        </group>
        <mesh material={materials.shadow} position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[3.1, 5.6]} />
        </mesh>
      </group>

      <group ref={trafficRoot} />
      <group ref={rivalRoot} />
      <group ref={pickupRoot} />
      <instancedMesh ref={particleMesh} args={[undefined, undefined, MAX_PARTICLES]} material={materials.spark} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
      </instancedMesh>
      <instancedMesh ref={smokeMesh} userData={{ lowHide: true }} args={[undefined, undefined, MAX_PARTICLES]} material={materials.smoke} frustumCulled={false}>
        <planeGeometry args={[1, 1]} />
      </instancedMesh>
      <instancedMesh ref={streakMesh} userData={{ lowHide: true }} args={[undefined, undefined, STREAKS]} material={materials.streak} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
      </instancedMesh>
    </>
  );
}
