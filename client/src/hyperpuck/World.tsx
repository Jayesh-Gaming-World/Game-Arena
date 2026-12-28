import { useFrame, useThree } from "@react-three/fiber";
import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useModel } from "../ArenaLights";
import {
  CORNER_CHAMFER, GOAL_HALF_X, MALLET_RADIUS, PUCK_RADIUS, TABLE_HALF_X, TABLE_HALF_Z,
  step, type Game, type GameEvent, type Input,
} from "./game";
import { IceReflection } from "./Reflection";
import { BLUE, RED, glowTexture, iceGeometry, iceSurfaceMaps, iceTexture, lineGeometry } from "./rink";
import { useGraphicsQuality } from "../graphicsQuality";
import { goalEndZ } from "./controls";

const tableModel = require("../../assets/models/hyper-puck-table.glb") as number;
const malletModel = require("../../assets/models/hyper-puck-mallet.glb") as number;
const puckModel = require("../../assets/models/hyper-puck-puck.glb") as number;
const archModel = require("../../assets/models/hyper-puck-arch.glb") as number;

const CYAN = "#00d4ff";
const CRIMSON = "#ff1e4d";
const ORANGE = "#efab49";

/** Pointer position on the stage in device coordinates; the world turns it into a spot on the ice. */
export type Pointer = { x: number; y: number; moved: boolean };

export type WorldProps = {
  game: Game;
  input: Input;
  pointer: Pointer;
  paused: boolean;
  onEvents: (events: GameEvent[]) => void;
  onFrame: () => void;
  onReady?: () => void;
  /** Online 1v1: seat 2 sees the table rotated so its own mallet is at the bottom. */
  mirror?: boolean;
  /** Online 1v1: advance the displayed match from server snapshots instead of the local AI game. */
  drive?: (game: Game, dt: number) => GameEvent[];
};

type Effects = { shake: number; flashPlayer: number; flashAi: number };

const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false } as const;
const hdr = (color: string, strength: number) => new THREE.Color(color).multiplyScalar(strength);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Keeps the brushed grain and knurling sharp at the grazing angles the camera sees them from. */
function sharpen(material: THREE.MeshStandardMaterial) {
  for (const map of [material.map, material.normalMap, material.roughnessMap, material.aoMap]) {
    if (map) map.anisotropy = 16;
  }
}

/** Reflections for the glossy ice, metal rails and mallets: a small neon studio baked into an environment map. */
function useArenaEnvironment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    try {
      const studio = new THREE.Scene();
      studio.background = new THREE.Color("#04060e");
      const panel = (color: string, strength: number, w: number, h: number, x: number, y: number, z: number) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: hdr(color, strength), side: THREE.DoubleSide }));
        mesh.position.set(x, y, z);
        mesh.lookAt(0, 0, 0);
        studio.add(mesh);
      };
      panel(BLUE, 1.8, 1.2, 9, -9, 3, 1);
      panel(RED, 1.8, 1.2, 9, 9, 3, -3);
      panel(RED, 2, 8, 1, 0, 2.5, -10);
      panel(BLUE, 0.7, 8, 1, 0, 3, 10);
      panel("#dbe8ff", 4, 1.4, 1.4, -4, 8, -3);
      panel("#dbe8ff", 3, 1.4, 1.4, 4, 8, 3);
      panel("#8aa4d8", 0.35, 7, 7, 0, 10, 0);
      // Long soft boxes and pin lights: they draw crisp streaks along the brushed rails and chamfers.
      for (const x of [-5.5, -2, 2, 5.5]) panel("#cfe0ff", 2.2, 0.22, 7, x, 7.5, -1);
      panel("#ffffff", 1.1, 12, 0.3, 0, 5, -8);
      panel("#ffb26a", 1.2, 0.5, 0.5, -7, 1.5, 6);
      panel("#6ab8ff", 1.2, 0.5, 0.5, 7, 1.5, 6);
      const pmrem = new THREE.PMREMGenerator(gl);
      target = pmrem.fromScene(studio, 0.03);
      pmrem.dispose();
      scene.environment = target.texture;
    } catch {
      // Without float render targets the scene is simply lit by its lamps.
    }
    return () => {
      scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene]);
}

/** Broadcast view from behind the player's goal, fitted so the whole table shows on any stage shape. */
function Rig({ effects }: { effects: Effects }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  useEffect(() => {
    (camera as THREE.PerspectiveCamera & { manual?: boolean }).manual = true;
  }, [camera]);
  const scratch = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ clock }) => {
    const aspect = size.width / Math.max(1, size.height);
    const tall = clamp01((1.35 - aspect) / 0.65);
    camera.position.set(0, 4.6 + 4.4 * tall, 6.8 - 1.6 * tall);
    camera.lookAt(0, 0, -0.35 + 0.55 * tall);
    camera.updateMatrixWorld();
    let minY = Infinity;
    let maxY = -Infinity;
    let maxX = 0;
    for (const x of [-2.5, 2.5]) {
      for (const [y, z] of [[-0.42, 4.1], [0.32, 4.1], [0.32, -4.1]]) {
        scratch.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
        const depth = -scratch.z;
        minY = Math.min(minY, scratch.y / depth);
        maxY = Math.max(maxY, scratch.y / depth);
        maxX = Math.max(maxX, Math.abs(scratch.x) / depth);
      }
    }
    // Leave headroom above the table for the spotlights, light arch and scoreboard.
    const bottom = -0.985;
    const top = 0.65 - 0.05 * tall;
    const half = Math.max((maxY - minY) / (top - bottom), maxX / (0.985 * aspect));
    const center = (minY + maxY) / 2 - (half * (top + bottom)) / 2;
    const near = 0.3;
    camera.projectionMatrix.makePerspective(-near * half * aspect, near * half * aspect, near * (center + half), near * (center - half), near, 80);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    if (effects.shake > 0) {
      const s = effects.shake * effects.shake * 0.22;
      camera.position.x += Math.sin(clock.elapsedTime * 67) * s;
      camera.position.y += Math.cos(clock.elapsedTime * 53) * s;
    }
  }, -1);
  return null;
}

function Ice() {
  const { high } = useGraphicsQuality();
  const texture = useMemo(() => iceTexture(), []);
  const geometry = useMemo(() => iceGeometry(), []);
  const blue = useMemo(() => lineGeometry(BLUE), []);
  const red = useMemo(() => lineGeometry(RED), []);
  const blueCore = useMemo(() => lineGeometry(BLUE, 0.2), []);
  const redCore = useMemo(() => lineGeometry(RED, 0.2), []);
  const surface = useMemo(() => iceSurfaceMaps(), []);
  return (
    <group>
      <mesh geometry={geometry} position={[0, 0.001, 0]} receiveShadow>
        <meshStandardMaterial
          normalMap={surface?.normal ?? null}
          normalScale={[0.75, 0.75]}
          roughnessMap={surface?.rough ?? null}
          color={texture ? "#ffffff" : "#0d2040"}
          map={texture}
          emissive="#ffffff"
          emissiveMap={texture}
          emissiveIntensity={texture ? 0.11 : 0}
          roughness={surface ? 1 : 0.78}
          metalness={0.08}
          envMapIntensity={0.12}
        />
      </mesh>
      <mesh geometry={blue} position={[0, 0.006, 0]}>
        <meshBasicMaterial color={hdr(BLUE, 0.85)} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <mesh geometry={red} position={[0, 0.006, 0]}>
        <meshBasicMaterial color={hdr(RED, 0.95)} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      {/* A near-white core down the middle of each tube. */}
      <mesh geometry={blueCore} position={[0, 0.0075, 0]}>
        <meshBasicMaterial color={hdr("#9fe2ff", 0.7)} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <mesh geometry={redCore} position={[0, 0.0075, 0]}>
        <meshBasicMaterial color={hdr("#ff9db2", 0.7)} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      {surface && high ? <IceReflection wear={surface.rough} /> : null}
    </group>
  );
}

/** Cut-corner wedges that match the physics, and the glowing pockets behind both goal slots. */
function RinkTrim({ effects }: { effects: Effects }) {
  const soft = useMemo(() => glowTexture(1.5), []);
  const spills = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const wedge = useMemo(() => {
    const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(CORNER_CHAMFER, 0), new THREE.Vector2(0, CORNER_CHAMFER)]);
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.13, bevelEnabled: false });
    geometry.rotateX(-Math.PI / 2);
    return geometry;
  }, []);
  const playerGlow = useRef<THREE.MeshBasicMaterial>(null);
  const aiGlow = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(() => {
    playerGlow.current?.color.set(CYAN).multiplyScalar(0.65 + effects.flashPlayer * 0.8);
    aiGlow.current?.color.set(CRIMSON).multiplyScalar(0.7 + effects.flashAi * 0.8);
    spills.current.forEach((spill, i) => {
      if (spill) spill.opacity = 0.12 + (i === 0 ? effects.flashPlayer : effects.flashAi) * 0.24;
    });
  });
  const corners: [number, number, number][] = [
    [-TABLE_HALF_X, TABLE_HALF_Z, 0],
    [TABLE_HALF_X, TABLE_HALF_Z, Math.PI / 2],
    [TABLE_HALF_X, -TABLE_HALF_Z, Math.PI],
    [-TABLE_HALF_X, -TABLE_HALF_Z, -Math.PI / 2],
  ];
  return (
    <group>
      {corners.map(([x, z, turn]) => (
        <group key={turn} position={[x, 0, z]} rotation={[0, turn, 0]}>
          <mesh geometry={wedge}>
            <meshStandardMaterial color="#5b677c" metalness={0.85} roughness={0.3} />
          </mesh>
          <mesh position={[CORNER_CHAMFER / 2, 0.133, -CORNER_CHAMFER / 2]} rotation={[0, -Math.PI / 4, 0]}>
            <boxGeometry args={[CORNER_CHAMFER * 1.2, 0.014, 0.03]} />
            <meshBasicMaterial color={hdr(z > 0 ? CYAN : CRIMSON, 0.85)} toneMapped={false} />
          </mesh>
        </group>
      ))}
      {[1, -1].map((s, side) => (
        <group key={s} position={[0, 0, s * TABLE_HALF_Z]}>
          {/* Sensor light spilling up out of the pocket and onto the ice in front of the slot. */}
          <mesh position={[0, 0.012, s * 0.06]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[GOAL_HALF_X * 2.7, 0.8]} />
            <meshBasicMaterial ref={(o) => { spills.current[side] = o; }} map={soft} color={s > 0 ? CYAN : CRIMSON} opacity={0.12} {...additive} />
          </mesh>
          <mesh position={[0, -0.04, s * 0.17]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[GOAL_HALF_X * 2, 0.36]} />
            <meshBasicMaterial color="#020309" />
          </mesh>
          <mesh position={[0, 0.045, s * 0.33]}>
            <boxGeometry args={[GOAL_HALF_X * 1.8, 0.04, 0.02]} />
            <meshBasicMaterial ref={s > 0 ? playerGlow : aiGlow} toneMapped={false} />
          </mesh>
          {/* Goal posts: a lit glass tube held between two machined collars. */}
          {[-GOAL_HALF_X, GOAL_HALF_X].map((x) => (
            <group key={x} position={[x, 0, 0]}>
              <mesh position={[0, 0.125, 0]}>
                <cylinderGeometry args={[0.026, 0.026, 0.2, 24]} />
                <meshBasicMaterial color={hdr(s > 0 ? CYAN : CRIMSON, 0.9)} toneMapped={false} />
              </mesh>
              <mesh position={[0, 0.125, 0]}>
                <cylinderGeometry args={[0.04, 0.04, 0.2, 24, 1, true]} />
                <meshStandardMaterial color="#dbe8ff" roughness={0.06} metalness={0.4} transparent opacity={0.24} depthWrite={false} />
              </mesh>
              {[0.015, 0.125, 0.24].map((y) => (
                <mesh key={y} position={[0, y, 0]} castShadow>
                  <cylinderGeometry args={[0.047, 0.047, y === 0.125 ? 0.012 : 0.034, 24]} />
                  <meshStandardMaterial color="#aab6ca" roughness={0.24} metalness={1} />
                </mesh>
              ))}
              <mesh position={[0, 0.262, 0]}>
                <sphereGeometry args={[0.03, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2]} />
                <meshBasicMaterial color={hdr(s > 0 ? CYAN : CRIMSON, 0.85)} toneMapped={false} />
              </mesh>
            </group>
          ))}
        </group>
      ))}
    </group>
  );
}

function FallbackTable() {
  return (
    <group>
      {[-1, 1].map((s) => (
        <group key={s}>
          <mesh position={[s * (TABLE_HALF_X + 0.22), -0.05, 0]}>
            <boxGeometry args={[0.44, 0.5, TABLE_HALF_Z * 2 + 0.9]} />
            <meshStandardMaterial color="#3d4757" metalness={0.8} roughness={0.35} />
          </mesh>
          {[-1, 1].map((e) => (
            <mesh key={e} position={[e * 1.51, -0.05, s * (TABLE_HALF_Z + 0.22)]}>
              <boxGeometry args={[1.54, 0.5, 0.44]} />
              <meshStandardMaterial color="#3d4757" metalness={0.8} roughness={0.35} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

function Table({ onLoaded }: { onLoaded: () => void }) {
  const model = useModel(tableModel);
  const prepared = useMemo(() => {
    if (!model) return null;
    model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as THREE.MeshStandardMaterial;
      material.envMapIntensity = 0.4;
      material.roughness = Math.max(material.roughness, 0.5);
      material.metalness = Math.min(material.metalness, 0.5);
      sharpen(material);
      if (!material.name.startsWith("LED")) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      if (material.name === "LEDCyan") {
        material.emissive.set("#12b4ff");
        material.emissiveIntensity = 0.4;
      } else if (material.name === "LEDRed") {
        material.emissive.set("#ff1a45");
        material.emissiveIntensity = 0.45;
      } else if (material.name === "LEDAmber") {
        material.emissive.set("#ff6a1a");
        material.emissiveIntensity = 0.4;
      }
    });
    return model;
  }, [model]);
  useEffect(() => {
    if (prepared) onLoaded();
  }, [prepared]);
  return prepared ? <primitive object={prepared} /> : <FallbackTable />;
}

/** A tiny attract screen: blocks and a score bar, tinted by its cabinet's colour. */
function screenTexture(seed: number): THREE.DataTexture {
  const width = 32;
  const height = 24;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const block = (((x >> 2) * 7 + (y >> 2) * 13 + seed * 5) % 11) < 3 && y > 3 && y < 19;
      const bar = y === 21 && x > 4 && x < 27;
      const v = block || bar ? 255 : 38 + Math.round((y / height) * 60);
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

/** The table's legs and the dark arena floor under it. */
function Floor() {
  const glow = useMemo(() => glowTexture(1.6), []);
  const grid = useMemo(() => {
    const points: number[] = [];
    for (let i = -20; i <= 20; i += 1) points.push(i * 1.4, 0, -28, i * 1.4, 0, 28, -28, 0, i * 1.4, 28, 0, i * 1.4);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    return geometry;
  }, []);
  // Other machines in the dark of the arcade: cabinet, lit screen and marquee.
  const cabinets = useMemo(
    () =>
      [-1, 1].flatMap((side) =>
        [-10.4, -7.4, -4.4, -1.4].map((z, i) => ({
          x: side * (7.5 + (i % 2) * 0.7), z, turn: -side * 0.95,
          screen: ["#1a6bff", "#8a2be2", "#ff2a5c", "#00b3a4"][(i + (side > 0 ? 2 : 0)) % 4],
          art: i,
        })),
      ),
    [],
  );
  const screens = useMemo(() => [0, 1, 2, 3].map(screenTexture), []);
  return (
    <group>
      <lineSegments geometry={grid} position={[0, -1.79, 0]}>
        <lineBasicMaterial color="#1c3a78" opacity={0.28} {...additive} />
      </lineSegments>
      {cabinets.map((c) => (
        <group key={c.x + "/" + c.z} position={[c.x, -1.8, c.z]} rotation={[0, c.turn, 0]}>
          <mesh position={[0, 0.5, 0]}>
            <boxGeometry args={[0.9, 1, 0.78]} />
            <meshStandardMaterial color="#080b15" roughness={0.42} metalness={0.6} />
          </mesh>
          <mesh position={[0, 1.04, 0.3]} rotation={[0.22, 0, 0]}>
            <boxGeometry args={[0.9, 0.08, 0.5]} />
            <meshStandardMaterial color="#10162a" roughness={0.3} metalness={0.7} />
          </mesh>
          <mesh position={[0, 1.45, -0.1]}>
            <boxGeometry args={[0.9, 0.9, 0.5]} />
            <meshStandardMaterial color="#05070e" roughness={0.3} metalness={0.6} />
          </mesh>
          <mesh position={[0, 1.42, 0.156]}>
            <planeGeometry args={[0.66, 0.5]} />
            <meshBasicMaterial map={screens[c.art]} color={hdr(c.screen, 0.75)} toneMapped={false} />
          </mesh>
          <mesh position={[0, 1.99, 0.06]}>
            <boxGeometry args={[0.9, 0.2, 0.42]} />
            <meshStandardMaterial color="#070a14" emissive={c.screen} emissiveIntensity={0.5} />
          </mesh>
          {[-0.455, 0.455].map((x) => (
            <mesh key={x} position={[x, 1.06, 0.2]}>
              <boxGeometry args={[0.018, 2.05, 0.018]} />
              <meshBasicMaterial color={hdr(c.screen, 0.8)} toneMapped={false} />
            </mesh>
          ))}
          <mesh position={[0, 0.011, 0.75]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[2.2, 2]} />
            <meshBasicMaterial map={glow} color={c.screen} opacity={0.17} {...additive} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, -1.8, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color="#05070d" roughness={0.45} metalness={0.5} envMapIntensity={0.25} />
      </mesh>
      {[[-2.6, 2.4, BLUE], [2.6, -2.4, RED], [-2.6, -2.6, "#1a4fff"], [2.6, 2.6, "#1a6bff"]].map(([x, z, color]) => (
        <mesh key={x + "/" + z} position={[x as number, -1.78, z as number]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[5.5, 5.5]} />
          <meshBasicMaterial map={glow} color={color as string} opacity={0.2} {...additive} />
        </mesh>
      ))}
    </group>
  );
}

const beamVertex = `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = -mv.xyz;
  vNormal = normalMatrix * normal;
  gl_Position = projectionMatrix * mv;
}`;
const beamFragment = `
uniform vec3 color;
uniform float strength;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float edge = pow(abs(dot(normalize(vNormal), normalize(vView))), 2.2);
  float along = pow(vUv.y, 2.0);
  gl_FragColor = vec4(color * strength, edge * along);
}`;

/** Spotlights and drifting haze placed from the camera, so they frame the table on every screen shape. */
function Atmosphere({ effects }: { effects: Effects }) {
  const camera = useThree((s) => s.camera);
  const glow = useMemo(() => glowTexture(2.4), []);
  const haze = useMemo(() => glowTexture(1.4, true), []);
  const lamps = useMemo(
    () =>
      [
        { u: -0.74, v: 0.93, color: "#5aa8ff", aim: [-2.6, -0.6, -1.5] },
        { u: -0.36, v: 0.95, color: "#8cc4ff", aim: [-1.4, -0.6, -4.6] },
        { u: 0.42, v: 0.95, color: "#ff4a72", aim: [1.4, -0.6, -4.6] },
        { u: 0.78, v: 0.93, color: "#ff2450", aim: [2.7, -0.6, -1.5] },
      ].map((lamp) => ({
        ...lamp,
        beam: new THREE.ShaderMaterial({
          vertexShader: beamVertex,
          fragmentShader: beamFragment,
          uniforms: { color: { value: new THREE.Color(lamp.color) }, strength: { value: 0.18 } },
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        }),
      })),
    [],
  );
  const groups = useRef<(THREE.Group | null)[]>([]);
  const cones = useRef<(THREE.Mesh | null)[]>([]);
  const clouds = useRef<(THREE.Sprite | null)[]>([]);
  const puffs = useMemo(
    () => [
      { u: -0.86, v: 0.42, color: "#3d74c8", size: 5.5 },
      { u: -0.55, v: 0.72, color: "#2b57a8", size: 4.5 },
      { u: 0.86, v: 0.45, color: "#b02a5c", size: 5.5 },
      { u: 0.58, v: 0.74, color: "#7a2458", size: 4.5 },
      { u: 0.02, v: 0.92, color: "#27386a", size: 5 },
    ],
    [],
  );
  const v = useMemo(() => ({ from: new THREE.Vector3(), to: new THREE.Vector3(), dir: new THREE.Vector3(), down: new THREE.Vector3(0, -1, 0) }), []);
  const place = (target: THREE.Vector3, u: number, w: number, depth: number) => {
    target.set(u, w, 0.5).unproject(camera).sub(camera.position).normalize();
    target.multiplyScalar(depth).add(camera.position);
  };
  useFrame(({ clock }) => {
    lamps.forEach((lamp, i) => {
      place(v.from, lamp.u, lamp.v, 13.5);
      groups.current[i]?.position.copy(v.from);
      const cone = cones.current[i];
      if (!cone) return;
      v.to.fromArray(lamp.aim);
      v.dir.subVectors(v.to, v.from);
      const length = v.dir.length();
      v.dir.normalize();
      cone.quaternion.setFromUnitVectors(v.down, v.dir);
      cone.position.copy(v.from).addScaledVector(v.dir, length / 2);
      cone.scale.set(1, length, 1);
      const flash = i < 2 ? effects.flashAi : effects.flashPlayer;
      lamp.beam.uniforms.strength.value = 0.18 + Math.sin(clock.elapsedTime * 0.8 + i) * 0.025 + flash * 0.18;
    });
    puffs.forEach((puff, i) => {
      const sprite = clouds.current[i];
      if (!sprite) return;
      place(v.from, puff.u + Math.sin(clock.elapsedTime * 0.11 + i * 2) * 0.04, puff.v, 14.5);
      sprite.position.copy(v.from);
    });
  });
  return (
    <group>
      {puffs.map((puff, i) => (
        <sprite key={i} userData={{ lowHide: true }} ref={(o) => { clouds.current[i] = o; }} scale={[puff.size, puff.size * 0.55, 1]} renderOrder={-2}>
          <spriteMaterial map={haze} color={puff.color} opacity={0.17} depthTest={false} {...additive} />
        </sprite>
      ))}
      {lamps.map((lamp, i) => (
        <group key={i}>
          <mesh userData={{ lowHide: true }} ref={(o) => { cones.current[i] = o; }} material={lamp.beam}>
            <cylinderGeometry args={[0.07, 1.25, 1, 32, 1, true]} />
          </mesh>
          <group ref={(o) => { groups.current[i] = o; }}>
            <mesh>
              <sphereGeometry args={[0.09, 16, 12]} />
              <meshBasicMaterial color={hdr("#f4f8ff", 0.9)} toneMapped={false} />
            </mesh>
            <sprite scale={[1.5, 1.5, 1]}>
              <spriteMaterial map={glow} color={lamp.color} opacity={0.25} {...additive} />
            </sprite>
          </group>
        </group>
      ))}
    </group>
  );
}

function teamMallet(model: THREE.Group, color: string): THREE.Group {
  const clone = model.clone(true);
  clone.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const source = mesh.material as THREE.MeshStandardMaterial;
    const name = source.name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    sharpen(source);
    if (name === "MalletShell") {
      mesh.material = new THREE.MeshPhysicalMaterial({
        color, emissive: color, emissiveIntensity: 0.06, roughness: 0.68, metalness: 0.08, clearcoat: 0.05, clearcoatRoughness: 0.65, envMapIntensity: 0.35,
      });
    } else if (name === "MalletCollar") {
      // Brushed aluminium, straight from the model's own maps.
      // Keep the collar distinct without a mirror-bright highlight.
      mesh.material = source.clone();
      const collar = mesh.material as THREE.MeshStandardMaterial;
      collar.roughness = Math.max(collar.roughness, 0.55);
      collar.metalness = Math.min(collar.metalness, 0.4);
      collar.envMapIntensity = 0.35;
      mesh.receiveShadow = false;
    } else if (name === "MalletGrip") {
      mesh.material = new THREE.MeshPhysicalMaterial({
        color, emissive: color, emissiveIntensity: 0.05, roughness: 0.72, metalness: 0.08, clearcoat: 0.05, clearcoatRoughness: 0.65,
        normalMap: source.normalMap, normalScale: new THREE.Vector2(1, 1), envMapIntensity: 0.35,
      });
    } else if (name === "MalletCoreGlow") {
      mesh.material = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.12, roughness: 0.7 });
    } else {
      mesh.material = new THREE.MeshStandardMaterial({ color: "#0b1220", emissive: color, emissiveIntensity: 0.03, roughness: 0.65, metalness: 0.15 });
    }
  });
  return clone;
}

function FallbackMallet({ color }: { color: string }) {
  return (
    <group>
      <mesh position={[0, 0.07, 0]}>
        <cylinderGeometry args={[MALLET_RADIUS, MALLET_RADIUS, 0.14, 40]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.06} roughness={0.68} />
      </mesh>
      <mesh position={[0, 0.2, 0]}>
        <sphereGeometry args={[0.16, 32, 20]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.08} roughness={0.72} />
      </mesh>
    </group>
  );
}

/** The tight dark ring where a striker or puck sits on the ice. */
function ContactShadow({ radius }: { radius: number }) {
  const soft = useMemo(() => glowTexture(0.75), []);
  return (
    <mesh position={[0, 0.0095, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={-1}>
      <planeGeometry args={[radius * 3, radius * 3]} />
      <meshBasicMaterial map={soft} color="#000000" opacity={0.85} transparent depthWrite={false} />
    </mesh>
  );
}

const Mallet = React.forwardRef<THREE.Group, { model: THREE.Group | null; color: string }>(function Mallet({ model, color }, ref) {
  const mesh = useMemo(() => (model ? teamMallet(model, color) : null), [model, color]);
  return (
    <group ref={ref}>
      {mesh ? <primitive object={mesh} /> : <FallbackMallet color={color} />}
      <ContactShadow radius={MALLET_RADIUS} />
      {/* A dark contact shadow anchors the solid striker; never paint a luminous halo under it. */}
    </group>
  );
});

const TRAIL_POINTS = 40;
const SPARKS = 900;

function makeRibbon(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3 * 3), 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3 * 3), 3));
  const index: number[] = [];
  for (let i = 0; i < TRAIL_POINTS - 1; i += 1) {
    const a = i * 3;
    const b = a + 3;
    index.push(a, a + 1, b, a + 1, b + 1, b, a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
  }
  geometry.setIndex(index);
  return geometry;
}

const IMPACTS = 8;
type ImpactsHandle = { hit: (x: number, z: number, speed: number, color: string) => void };

/** A shockwave ring and a white-hot flash wherever the puck is struck hard. */
const Impacts = React.forwardRef<ImpactsHandle>(function Impacts(_, ref) {
  const soft = useMemo(() => glowTexture(2.2), []);
  const rings = useRef<(THREE.Mesh | null)[]>([]);
  const flashes = useRef<(THREE.Sprite | null)[]>([]);
  const pool = useMemo(() => ({ age: new Array<number>(IMPACTS).fill(1), power: new Array<number>(IMPACTS).fill(0), next: 0 }), []);
  React.useImperativeHandle(ref, () => ({
    hit(x, z, speed, color) {
      const i = pool.next;
      pool.next = (i + 1) % IMPACTS;
      pool.age[i] = 0;
      pool.power[i] = clamp01(speed / 11);
      const ring = rings.current[i];
      const flash = flashes.current[i];
      if (!ring || !flash) return;
      ring.position.set(x, 0.02, z);
      flash.position.set(x, 0.12, z);
      (ring.material as THREE.MeshBasicMaterial).color.set(color);
      flash.material.color.set(color);
    },
  }), [pool]);
  useFrame((_, delta) => {
    for (let i = 0; i < IMPACTS; i += 1) {
      const ring = rings.current[i];
      const flash = flashes.current[i];
      if (!ring || !flash) continue;
      pool.age[i] = Math.min(1, pool.age[i] + delta / 0.38);
      const t = pool.age[i];
      ring.visible = flash.visible = t < 1;
      if (t >= 1) continue;
      const power = pool.power[i];
      ring.scale.setScalar(0.18 + (1 - (1 - t) * (1 - t)) * (0.5 + power * 0.9));
      (ring.material as THREE.MeshBasicMaterial).opacity = (1 - t) * (1 - t) * (0.25 + power * 0.3);
      flash.scale.setScalar((0.5 + power) * (1 - t * 0.6));
      flash.material.opacity = Math.pow(1 - t, 3) * (0.12 + power * 0.2);
    }
  });
  return (
    <group>
      {Array.from({ length: IMPACTS }, (_, i) => (
        <group key={i}>
          <mesh ref={(o) => { rings.current[i] = o; }} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
            <ringGeometry args={[0.86, 1, 64]} />
            <meshBasicMaterial {...additive} side={THREE.DoubleSide} />
          </mesh>
          <sprite ref={(o) => { flashes.current[i] = o; }} visible={false}>
            <spriteMaterial map={soft} {...additive} />
          </sprite>
        </group>
      ))}
    </group>
  );
});

/** The overhead light arch and name board behind the far goal. */
function Arch({ effects }: { effects: Effects }) {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    camera.layers.enable(1);
  }, [camera]);
  const model = useModel(archModel);
  const sign = useRef<THREE.MeshStandardMaterial | null>(null);
  const prepared = useMemo(() => {
    if (!model) return null;
    model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as THREE.MeshStandardMaterial;
      sharpen(material);
      material.envMapIntensity = 0.4;
      material.roughness = Math.max(material.roughness, 0.5);
      // Mirrored lettering reads as broken text on the ice, so only the main camera (layer 1) sees it.
      if (material.name === "ArchSign") mesh.layers.set(1);
      if (material.name === "ArchLEDA") {
        material.emissive.set("#12b4ff");
        material.emissiveIntensity = 0.45;
      } else if (material.name === "ArchLEDB") {
        material.emissive.set("#ff1a45");
        material.emissiveIntensity = 0.5;
      } else if (material.name === "ArchSign") {
        material.emissive.set("#bfeaff");
        sign.current = material;
      }
    });
    return model;
  }, [model]);
  useFrame(({ clock }) => {
    if (sign.current) sign.current.emissiveIntensity = 0.62 + Math.sin(clock.elapsedTime * 2.2) * 0.02 + (effects.flashAi + effects.flashPlayer) * 0.35;
  });
  return prepared ? <primitive object={prepared} /> : null;
}

/** Everything that moves: physics stepping, mallets, puck, its fiery trail and the sparks. */
function Play({ game, input, pointer, paused, onEvents, onFrame, effects, onLoaded, mirror, drive }: Omit<WorldProps, "onReady"> & { effects: Effects; onLoaded: () => void }) {
  const camera = useThree((s) => s.camera);
  const malletSource = useModel(malletModel);
  const puckSource = useModel(puckModel);
  useEffect(() => {
    if (malletSource && puckSource) onLoaded();
  }, [malletSource, puckSource]);
  const puckMesh = useMemo(() => {
    if (!puckSource) return null;
    const clone = puckSource.clone(true);
    clone.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const source = mesh.material as THREE.MeshStandardMaterial;
      const name = source.name;
      mesh.castShadow = true;
      if (name === "PuckCollar") {
        sharpen(source);
        const collar = source.clone();
        collar.color.set("#503727");
        collar.emissive.set("#ff5a00");
        collar.emissiveIntensity = 0.04;
        collar.roughness = Math.max(collar.roughness, 0.55);
        collar.metalness = Math.min(collar.metalness, 0.25);
        collar.envMapIntensity = 0.3;
        mesh.material = collar;
        return;
      }
      const color = name === "PuckRingGlow" ? "#ffd28c" : name === "PuckEdgeGlow" ? ORANGE : "#d88b32";
      mesh.material = new THREE.MeshStandardMaterial({ color, emissive: ORANGE, emissiveIntensity: 0.17, roughness: 0.65, metalness: 0.08, envMapIntensity: 0.3 });
    });
    return clone;
  }, [puckSource]);

  const playerRef = useRef<THREE.Group>(null);
  const aiRef = useRef<THREE.Group>(null);
  const puckRef = useRef<THREE.Group>(null);
  const spin = useRef<THREE.Group>(null);
  const puckLight = useRef<THREE.PointLight>(null);
  const flashPlayer = useRef<THREE.PointLight>(null);
  const flashAi = useRef<THREE.PointLight>(null);
  const glow = useMemo(() => glowTexture(1.8), []);
  const impacts = useRef<ImpactsHandle>(null);
  const haloRef = useRef<THREE.Mesh>(null);
  const shadowRef = useRef<THREE.Group>(null);

  const ribbon = useMemo(makeRibbon, []);
  const aura = useMemo(makeRibbon, []);
  const history = useRef<{ x: number; z: number; t: number }[]>([]);
  const simTime = useRef(0);
  const sparks = useMemo(() => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPARKS * 6), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(SPARKS * 6), 3));
    const dots = new THREE.BufferGeometry();
    dots.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3));
    dots.setAttribute("color", new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3));
    return {
      geometry,
      dots,
      p: new Float32Array(SPARKS * 3),
      v: new Float32Array(SPARKS * 3),
      life: new Float32Array(SPARKS),
      max: new Float32Array(SPARKS),
      next: 0,
      emit: 0,
    };
  }, []);

  function spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number) {
    const i = sparks.next;
    sparks.next = (i + 1) % SPARKS;
    sparks.p.set([x, y, z], i * 3);
    sparks.v.set([vx, vy, vz], i * 3);
    sparks.life[i] = sparks.max[i] = life;
  }

  /** A shower thrown away from a hit, around the direction (nx, nz). */
  function burst(x: number, z: number, nx: number, nz: number, speed: number, count: number) {
    for (let i = 0; i < count; i += 1) {
      const spread = (Math.random() - 0.5) * 2.6;
      const c = Math.cos(spread);
      const s = Math.sin(spread);
      const v = (0.25 + Math.random()) * speed * 0.42;
      spawn(x, 0.07, z, (nx * c - nz * s) * v, 0.4 + Math.random() * speed * 0.2, (nx * s + nz * c) * v, 0.25 + Math.random() * 0.55);
    }
  }

  const ray = useMemo(() => ({ caster: new THREE.Raycaster(), plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.12), hit: new THREE.Vector3(), ndc: new THREE.Vector2() }), []);
  const color = useMemo(() => new THREE.Color(), []);

  useFrame(({ clock }, delta) => {
    const dt = paused ? 0 : Math.min(delta, 1 / 30);
    if (pointer.moved && !paused) {
      ray.ndc.set(pointer.x, pointer.y);
      ray.caster.setFromCamera(ray.ndc, camera);
      if (ray.caster.ray.intersectPlane(ray.plane, ray.hit)) {
        // The mirrored view rotates the table 180°, so undo that for the server's table space.
        input.target = mirror ? { x: -ray.hit.x, z: -ray.hit.z } : { x: ray.hit.x, z: ray.hit.z };
      }
      pointer.moved = false;
    }
    // The online driver still receives the authoritative frozen snapshot while local time is stopped.
    const events = drive ? drive(game, dt) : paused ? [] : step(game, input, dt);
    for (const event of events) {
      if (event.type === "wall" && event.speed > 4) impacts.current?.hit(event.x, event.z, event.speed, "#ffb347");
      if (event.type === "hit" && (event.smash || event.speed > 5)) impacts.current?.hit(event.x, event.z, event.speed, event.smash ? "#ffe2a8" : "#8fdcff");
      if (event.type === "goal") impacts.current?.hit(game.puck.x, event.by === "player" ? -TABLE_HALF_Z : TABLE_HALF_Z, 14, event.by === "player" ? CRIMSON : CYAN);
      if (event.type === "wall" && event.speed > 2.5) {
        burst(event.x, event.z, event.nx, event.nz, event.speed, Math.round(event.speed * (event.speed > 6 ? 9 : 3)));
        if (event.speed > 7) effects.shake = Math.max(effects.shake, 0.25);
      } else if (event.type === "hit") {
        const nx = game.puck.vx / (event.speed || 1);
        const nz = game.puck.vz / (event.speed || 1);
        burst(event.x, event.z, nx, nz, event.speed, Math.round(event.speed * (event.smash ? 12 : 2.5)));
        if (event.smash) effects.shake = Math.max(effects.shake, 0.45);
      } else if (event.type === "goal") {
        const mine = event.by === "player";
        const z = goalEndZ(mine, mirror, TABLE_HALF_Z);
        if (mine) effects.flashAi = 1;
        else effects.flashPlayer = 1;
        effects.shake = 0.9;
        burst(game.puck.x, z, 0, z < 0 ? 1 : -1, 11, 220);
      }
    }
    if (events.length) onEvents(events);

    effects.shake = Math.max(0, effects.shake - dt * 1.8);
    effects.flashAi = Math.max(0, effects.flashAi - dt * 0.9);
    effects.flashPlayer = Math.max(0, effects.flashPlayer - dt * 0.9);
    if (flashAi.current) flashAi.current.intensity = effects.flashAi * 6;
    if (flashPlayer.current) flashPlayer.current.intensity = effects.flashPlayer * 6;

    playerRef.current?.position.set(game.player.x, 0, game.player.z);
    aiRef.current?.position.set(game.ai.x, 0, game.ai.z);

    // Puck: drops onto the spot at a faceoff and sinks into the pocket after a goal.
    const puck = game.puck;
    let px = puck.x;
    let py = 0;
    let pz = puck.z;
    if (game.phase === "faceoff") {
      const fall = clamp01(game.timer / 0.55);
      py = fall * fall * 1.3;
    } else if (game.phase === "goal") {
      py = -0.05;
      pz = Math.sign(puck.z) * (TABLE_HALF_Z + 0.2);
    }
    const speed = game.phase === "play" ? Math.hypot(puck.vx, puck.vz) : 0;
    const heat = clamp01((speed - 1.2) / 7);
    puckRef.current?.position.set(px, py, pz);
    if (spin.current) spin.current.rotation.y += dt * (1 + speed * 1.6);
    if (puckLight.current) puckLight.current.intensity = game.phase === "goal" ? 0.1 : 0.25 + heat * 0.2;
    if (shadowRef.current) {
      // The shadow stays on the ice and tightens as the puck drops onto it.
      shadowRef.current.visible = game.phase !== "goal";
      shadowRef.current.position.set(px, 0, pz);
      shadowRef.current.scale.setScalar(1 + py * 0.5);
    }
    if (haloRef.current) {
      haloRef.current.visible = game.phase !== "goal";
      haloRef.current.position.set(px, 0.014, pz);
      haloRef.current.scale.setScalar(1 + heat * 0.35);
    }

    // Trail history, about a third of a second long.
    if (!paused) simTime.current += dt;
    const now = simTime.current;
    const trail = history.current;
    if (game.phase !== "play") trail.length = 0;
    else if (!paused) trail.unshift({ x: puck.x, z: puck.z, t: now });
    while (trail.length && (now - trail[trail.length - 1].t > 0.46 || trail.length > TRAIL_POINTS)) trail.pop();
    for (const [geometry, width, strength] of [[ribbon, 0.78, 0.68], [aura, 1.45, 0.12]] as const) {
      const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
      const col = geometry.getAttribute("color") as THREE.BufferAttribute;
      for (let i = 0; i < TRAIL_POINTS; i += 1) {
        const at = trail[Math.min(i, trail.length - 1)] ?? { x: px, z: pz, t: now };
        const before = trail[Math.max(0, Math.min(i, trail.length - 1) - 1)] ?? at;
        const after = trail[Math.min(i + 1, trail.length - 1)] ?? at;
        let dx = after.x - before.x;
        let dz = after.z - before.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const age = clamp01((now - at.t) / 0.46);
        const w = PUCK_RADIUS * width * (1 - age);
        pos.setXYZ(i * 3, at.x - dz * w, 0.035, at.z + dx * w);
        pos.setXYZ(i * 3 + 1, at.x, 0.04, at.z);
        pos.setXYZ(i * 3 + 2, at.x + dz * w, 0.035, at.z - dx * w);
        const fade = i < trail.length ? Math.pow(1 - age, 1.6) * (0.2 + heat * 0.8) * strength : 0;
        col.setXYZ(i * 3, 0, 0, 0);
        color.setRGB(1, 0.5 * (1 - age) + 0.04, 0.08 * (1 - age)).multiplyScalar(fade);
        col.setXYZ(i * 3 + 1, color.r, color.g, color.b);
        col.setXYZ(i * 3 + 2, 0, 0, 0);
      }
      pos.needsUpdate = true;
      col.needsUpdate = true;
      geometry.boundingSphere = null;
    }

    // Embers stream off a fast puck.
    if (heat > 0.1 && !paused) {
      sparks.emit += dt * heat * heat * 420;
      while (sparks.emit >= 1) {
        sparks.emit -= 1;
        const back = Math.random() * 0.12;
        spawn(
          puck.x + (Math.random() - 0.5) * 0.3 - puck.vx * back * 0.1, 0.05, puck.z + (Math.random() - 0.5) * 0.3 - puck.vz * back * 0.1,
          -puck.vx * (0.05 + Math.random() * 0.25) + (Math.random() - 0.5) * 1.2, Math.random() * 1.3, -puck.vz * (0.05 + Math.random() * 0.25) + (Math.random() - 0.5) * 1.2,
          0.2 + Math.random() * 0.5,
        );
      }
    }
    const line = sparks.geometry.getAttribute("position") as THREE.BufferAttribute;
    const lineColor = sparks.geometry.getAttribute("color") as THREE.BufferAttribute;
    const dot = sparks.dots.getAttribute("position") as THREE.BufferAttribute;
    const dotColor = sparks.dots.getAttribute("color") as THREE.BufferAttribute;
    for (let i = 0; i < SPARKS; i += 1) {
      const k = i * 3;
      if (sparks.life[i] > 0) {
        sparks.life[i] -= dt;
        sparks.v[k + 1] -= 5.5 * dt;
        sparks.p[k] += sparks.v[k] * dt;
        sparks.p[k + 1] += sparks.v[k + 1] * dt;
        sparks.p[k + 2] += sparks.v[k + 2] * dt;
        if (sparks.p[k + 1] < 0.02) {
          sparks.p[k + 1] = 0.02;
          sparks.v[k + 1] *= -0.45;
        }
      }
      const f = sparks.life[i] > 0 ? sparks.life[i] / sparks.max[i] : 0;
      const [x, y, z] = [sparks.p[k], f > 0 ? sparks.p[k + 1] : -50, sparks.p[k + 2]];
      line.setXYZ(i * 2, x, y, z);
      line.setXYZ(i * 2 + 1, x - sparks.v[k] * 0.045, y - sparks.v[k + 1] * 0.045, z - sparks.v[k + 2] * 0.045);
      lineColor.setXYZ(i * 2, 0.9 * f, 0.5 * f * f + 0.1 * f, 0.15 * f * f);
      lineColor.setXYZ(i * 2 + 1, 0.9 * f, 0.15 * f, 0);
      dot.setXYZ(i, x, y, z);
      dotColor.setXYZ(i, 0.75 * f, 0.35 * f * f, 0.12 * f * f);
    }
    line.needsUpdate = lineColor.needsUpdate = dot.needsUpdate = dotColor.needsUpdate = true;
    onFrame();
  });

  return (
    <group>
      <Mallet ref={playerRef} model={malletSource} color={mirror ? "#da4a59" : "#299de4"} />
      <Mallet ref={aiRef} model={malletSource} color={mirror ? "#299de4" : "#da4a59"} />
      <group ref={puckRef}>
        <group ref={spin}>
          {puckMesh ? (
            <primitive object={puckMesh} />
          ) : (
            <mesh position={[0, 0.038, 0]}>
              <cylinderGeometry args={[PUCK_RADIUS, PUCK_RADIUS, 0.075, 40]} />
              <meshStandardMaterial color={ORANGE} emissive={ORANGE} emissiveIntensity={0.17} roughness={0.65} />
            </mesh>
          )}
        </group>
        <pointLight ref={puckLight} position={[0, 0.55, 0]} color={ORANGE} distance={3.4} decay={2} />
      </group>
      <group ref={shadowRef}>
        <ContactShadow radius={PUCK_RADIUS} />
      </group>
      <mesh ref={haloRef} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.8, 0.8]} />
        <meshBasicMaterial map={glow} color={ORANGE} opacity={0.12} {...additive} />
      </mesh>
      <Impacts ref={impacts} />
      <mesh geometry={aura} frustumCulled={false}>
        <meshBasicMaterial vertexColors side={THREE.DoubleSide} {...additive} />
      </mesh>
      <mesh geometry={ribbon} frustumCulled={false}>
        <meshBasicMaterial vertexColors side={THREE.DoubleSide} {...additive} />
      </mesh>
      <lineSegments geometry={sparks.geometry} frustumCulled={false}>
        <lineBasicMaterial vertexColors {...additive} />
      </lineSegments>
      <points geometry={sparks.dots} frustumCulled={false}>
        <pointsMaterial vertexColors size={0.045} map={glow} {...additive} />
      </points>
      <pointLight ref={flashAi} position={[0, 0.9, goalEndZ(true, mirror, TABLE_HALF_Z)]} color={CYAN} intensity={0} distance={9} />
      <pointLight ref={flashPlayer} position={[0, 0.9, goalEndZ(false, mirror, TABLE_HALF_Z)]} color={CRIMSON} intensity={0} distance={9} />
    </group>
  );
}

export function HyperPuckWorld({ onReady, ...props }: WorldProps) {
  const effects = useRef<Effects>({ shake: 0, flashPlayer: 0, flashAi: 0 }).current;
  const loaded = useRef(0);
  const frames = useRef(0);
  const told = useRef(false);
  useArenaEnvironment();
  // Say when the models are in and have been drawn, so the poster can fade without a black flash.
  useFrame(() => {
    if (told.current || loaded.current < 2) return;
    frames.current += 1;
    if (frames.current > 3) {
      told.current = true;
      onReady?.();
    }
  });
  const bump = () => {
    loaded.current += 1;
  };
  return (
    <>
      <color attach="background" args={["#04060d"]} />
      {/* Fades the floor into the dark before its far edge can show as a line. */}
      <fog attach="fog" args={["#04060d", 13, 27]} />
      <Rig effects={effects} />
      <hemisphereLight args={["#c7ddff", "#201926", 0.8]} />
      <directionalLight
        position={[-2.6, 7, 2.2]}
        intensity={1.5}
        color="#e0ecff"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-radius={5}
        shadow-bias={-0.0004}
        shadow-normalBias={0.012}
        shadow-camera-left={-5}
        shadow-camera-right={5}
        shadow-camera-top={5}
        shadow-camera-bottom={-5}
        shadow-camera-near={2}
        shadow-camera-far={14}
      />
      <pointLight position={[-3.6, 1.8, 1.2]} color={BLUE} intensity={2.5} distance={9} />
      <pointLight position={[3.6, 1.8, -2.4]} color={RED} intensity={3} distance={9} />
      <Atmosphere effects={effects} />
      <Floor />
      <Arch effects={effects} />
      {/* The rink never turns: each player keeps blue at their own end and red at the far end. */}
      <Table onLoaded={bump} />
      <Ice />
      <RinkTrim effects={effects} />
      {/* Only the live pieces turn for seat 2, from the server's table space into its view. */}
      <group rotation={[0, props.mirror ? Math.PI : 0, 0]}>
        <Play {...props} effects={effects} onLoaded={bump} />
      </group>
    </>
  );
}
