import { useFrame, useThree } from "@react-three/fiber";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useModel } from "../ArenaLights";
import {
  BALL_RADIUS, diveReach, GOAL_HALF, GOAL_HEIGHT, keeperRig, NET_DEPTH, RUNUP_SECONDS,
  SPOT_Z, spread, step, curlAt, flightPoint, type Game, type GameEvent, type Input,
} from "./game";

const goalModel = require("../../assets/models/penalty-goal.glb") as number;
const ballModel = require("../../assets/models/penalty-ball.glb") as number;
const playersModel = require("../../assets/models/penalty-players.glb") as number;
const stadiumModel = require("../../assets/models/penalty-stadium.glb") as number;

/** GLB nodes with several materials load as a group of meshes; return the node itself either way. */
function modelNode(root: THREE.Object3D, name: string): THREE.Object3D | null {
  return root.getObjectByName(name) ?? null;
}

function cloneMaterials(object: THREE.Object3D, tune?: (m: THREE.MeshStandardMaterial) => void) {
  object.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const own = (m: THREE.Material) => {
      const c = m.clone() as THREE.MeshStandardMaterial;
      tune?.(c);
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
  });
}

type Props = { game: Game; input: Input; paused: boolean; onEvents: (events: GameEvent[]) => void; onFrame: () => void };

// ---------- shaders (no image textures, so web and native draw the same picture) ----------

const worldVertex = `
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const output = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>`;

const pitchFragment = `
varying vec3 vWorld;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float band(float d, float half_) { float w = fwidth(d); return 1.0 - smoothstep(half_ - w, half_ + w, abs(d)); }
void main() {
  vec2 p = vWorld.xz;
  float stripe = smoothstep(-0.025, 0.025, sin(p.y * 3.14159 / 2.75));
  vec3 grass = mix(vec3(0.014, 0.15, 0.032), vec3(0.045, 0.27, 0.06), stripe);
  // Mower blade sheen: neighbouring stripes catch the floodlights differently.
  grass *= mix(0.9, 1.1, stripe);
  float blades = noise(vec2(p.x * 90.0, p.y * 14.0));
  grass *= 0.93 + blades * 0.14;
  float fine = noise(p * 26.0) * 0.6 + noise(p * 7.0) * 0.4;
  grass *= 0.72 + fine * 0.56;
  grass *= 0.9 + noise(p * 0.55) * 0.2;
  float line = 0.0;
  line = max(line, band(p.y, 0.07));
  line = max(line, band(p.y - 5.5, 0.06) * step(abs(p.x), 9.22));
  line = max(line, band(abs(p.x) - 9.16, 0.06) * step(p.y, 5.56) * step(0.0, p.y));
  line = max(line, band(p.y - 16.5, 0.06) * step(abs(p.x), 20.22));
  line = max(line, band(abs(p.x) - 20.16, 0.06) * step(p.y, 16.56) * step(0.0, p.y));
  float spot = distance(p, vec2(0.0, 11.0));
  line = max(line, 1.0 - smoothstep(0.13, 0.13 + fwidth(spot), spot));
  line = max(line, band(spot - 9.15, 0.06) * step(16.5, p.y));
  vec3 chalk = vec3(0.9, 0.93, 0.88) * (0.86 + fine * 0.22);
  vec3 colour = mix(grass, chalk, line);
  // Floodlight pool on the goal mouth.
  float pool = exp(-dot(p - vec2(0.0, 5.0), p - vec2(0.0, 5.0)) / 260.0);
  colour *= 0.62 + pool * 0.8;
  // Cool rim from the far floodlight towers along the far touchline.
  float rim = exp(-pow(p.y + 4.0, 2.0) / 30.0);
  colour += vec3(0.02, 0.035, 0.05) * rim;
  gl_FragColor = vec4(colour, 1.0);
  ${output}
}`;

const netVertex = `
uniform vec3 hit;
uniform float since;
varying vec2 vGrid;
varying float vBulge;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vGrid = uv;
  float d = distance(world.xyz, hit);
  float wave = since < 3.0 ? exp(-d * d * 1.6) * exp(-since * 2.2) * cos(since * 14.0) : 0.0;
  world.z -= wave * 0.55;
  vBulge = abs(wave);
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const netFragment = `
uniform vec2 cells;
varying vec2 vGrid;
varying float vBulge;
void main() {
  vec2 g = vGrid * cells;
  vec2 d = abs(fract(g - 0.5) - 0.5) / max(fwidth(g), vec2(0.0001));
  float cord = 1.0 - min(min(d.x, d.y) / 1.15, 1.0);
  if (cord < 0.05) discard;
  gl_FragColor = vec4(vec3(0.86, 0.9, 0.95) + vBulge, cord * (0.55 + vBulge * 0.45));
  ${output}
}`;

const boardFragment = `
uniform float time;
uniform float cheer;
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  float along = vWorld.x + vWorld.z;
  float chevron = fract((along + abs(vUv.y - 0.5) * 1.1 - time * (1.2 + cheer * 4.0)) / 1.6);
  float panel = step(0.5, fract(along / 12.0 - time * 0.04));
  vec3 base = mix(vec3(0.004, 0.09, 0.05), vec3(0.08, 0.012, 0.11), panel);
  vec3 gold = vec3(1.0, 0.56, 0.08);
  vec3 colour = mix(base, gold * 0.8, step(chevron, 0.18) * (0.55 + cheer * 0.45));
  colour *= 0.75 + 0.25 * step(0.5, fract(vUv.y * 22.0));
  colour = mix(colour, gold, step(0.9, vUv.y));
  gl_FragColor = vec4(colour, 1.0);
  ${output}
}`;

const skyFragment = `
varying vec3 vWorld;
void main() {
  float h = clamp((vWorld.y - 2.0) / 30.0, 0.0, 1.0);
  vec3 colour = mix(vec3(0.012, 0.05, 0.075), vec3(0.001, 0.003, 0.012), h);
  // Soft floodlight haze rising behind the stands.
  float haze = exp(-pow(vWorld.y - 6.0, 2.0) / 18.0) * exp(-pow(vWorld.x, 2.0) / 900.0);
  colour += vec3(0.05, 0.08, 0.11) * haze;
  gl_FragColor = vec4(colour, 1.0);
  ${output}
}`;

const glowFragment = `
uniform vec3 tint;
uniform float strength;
varying vec2 vUv;
void main() {
  float d = distance(vUv, vec2(0.5)) * 2.0;
  float glow = pow(max(0.0, 1.0 - d), 2.2);
  gl_FragColor = vec4(tint, glow * strength);
  ${output}
}`;

// Truncated icosahedron: 12 black pentagons and 20 white hexagons with stitched seams.
const ballVertex = `
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vView;
void main() {
  vLocal = normalize(position);
  vec4 world = modelMatrix * vec4(position, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vView = cameraPosition - world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const ballFragment = `
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vView;
void main() {
  vec3 n = normalize(vLocal);
  float best = -1.0, second = -1.0, pent = 0.0;
  const float A = 0.525731, B = 0.850651, C = 0.57735, D = 0.356822, E = 0.934172;
  #define FACE(v, plane, black) { float s = dot(n, v) / plane; if (s > best) { second = best; best = s; pent = black; } else if (s > second) { second = s; } }
  for (int i = 0; i < 4; i++) {
    float a = i < 2 ? 1.0 : -1.0;
    float b = (i == 0 || i == 2) ? 1.0 : -1.0;
    FACE(vec3(0.0, a * A, b * B), 2.3274, 1.0)
    FACE(vec3(a * A, b * B, 0.0), 2.3274, 1.0)
    FACE(vec3(b * B, 0.0, a * A), 2.3274, 1.0)
    FACE(vec3(0.0, a * D, b * E), 2.2673, 0.0)
    FACE(vec3(a * D, b * E, 0.0), 2.2673, 0.0)
    FACE(vec3(b * E, 0.0, a * D), 2.2673, 0.0)
  }
  for (int i = 0; i < 8; i++) {
    vec3 v = vec3(i < 4 ? C : -C, (i == 0 || i == 1 || i == 4 || i == 5) ? C : -C, (i == 0 || i == 2 || i == 4 || i == 6) ? C : -C);
    FACE(v, 2.2673, 0.0)
  }
  float seam = smoothstep(0.0012, 0.0042, best - second);
  vec3 base = mix(vec3(0.82, 0.83, 0.86), vec3(0.012, 0.012, 0.018), pent);
  base = mix(vec3(0.09, 0.09, 0.1), base, seam);
  vec3 light = normalize(vec3(-0.35, 0.8, 0.55));
  vec3 normal = normalize(vNormalW);
  vec3 view = normalize(vView);
  float diffuse = max(dot(normal, light), 0.0);
  float shine = pow(max(dot(normal, normalize(light + view)), 0.0), 38.0);
  float rim = pow(1.0 - max(dot(normal, view), 0.0), 3.0);
  gl_FragColor = vec4(base * (0.42 + diffuse * 0.85) + shine * 0.45 * seam + rim * vec3(0.25, 0.45, 0.4), 1.0);
  ${output}
}`;

// ---------- people ----------

type Kit = { shirt: string; trim: string; shorts: string; socks: string; boots: string; skin: string; hair: string; gloves?: string; number?: boolean };

export type Rig = {
  root: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  arms: THREE.Group[];
  elbows: THREE.Group[];
  legs: THREE.Group[];
  knees: THREE.Group[];
};

function Limb({ radius, length, color, y }: { radius: number; length: number; color: string; y: number }) {
  return (
    <mesh position={[0, y, 0]} castShadow>
      <capsuleGeometry args={[radius, length, 6, 14]} />
      <meshStandardMaterial color={color} roughness={0.62} />
    </mesh>
  );
}

// An articulated player about 1.85 m tall. The group origin is at the hips.
/** Each sculpted Blender part, hung on the joint that drives it (positions match the old primitives). */
const PART_SLOTS: { part: string; joint: keyof Rig | "hips"; index?: number; position: [number, number, number]; mirror?: boolean }[] = [
  { part: "Hips", joint: "hips", position: [0, 0, 0] },
  { part: "Torso", joint: "torso", position: [0, 0, 0] },
  { part: "Head", joint: "head", position: [0, 0, 0] },
  { part: "UpperArm", joint: "arms", index: 0, position: [0, 0, 0], mirror: true },
  { part: "UpperArm", joint: "arms", index: 1, position: [0, 0, 0] },
  { part: "Forearm", joint: "elbows", index: 0, position: [0, 0, 0], mirror: true },
  { part: "Forearm", joint: "elbows", index: 1, position: [0, 0, 0] },
  { part: "Glove", joint: "elbows", index: 0, position: [0, -0.26, 0], mirror: true },
  { part: "Glove", joint: "elbows", index: 1, position: [0, -0.26, 0] },
  { part: "Thigh", joint: "legs", index: 0, position: [0, 0, 0], mirror: true },
  { part: "Thigh", joint: "legs", index: 1, position: [0, 0, 0] },
  { part: "Shin", joint: "knees", index: 0, position: [0, 0, 0], mirror: true },
  { part: "Shin", joint: "knees", index: 1, position: [0, 0, 0] },
  { part: "Boot", joint: "knees", index: 0, position: [0, -0.41, 0], mirror: true },
  { part: "Boot", joint: "knees", index: 1, position: [0, -0.41, 0] },
];

const Player = forwardRef<Rig, { kit: Kit }>(function Player({ kit }, ref) {
  const models = useModel(playersModel);
  const root = useRef<THREE.Group>(null);
  const torso = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const arms = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const elbows = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const legs = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const knees = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  useImperativeHandle(ref, () => ({
    get root() { return root.current!; },
    get torso() { return torso.current!; },
    get head() { return head.current!; },
    get arms() { return arms.map((a) => a.current!); },
    get elbows() { return elbows.map((a) => a.current!); },
    get legs() { return legs.map((a) => a.current!); },
    get knees() { return knees.map((a) => a.current!); },
  }) as Rig);
  const chest = useMemo(
    () => new THREE.LatheGeometry(
      [[0.001, 0], [0.165, 0.01], [0.17, 0.12], [0.19, 0.3], [0.225, 0.45], [0.2, 0.56], [0.11, 0.62], [0.001, 0.63]].map(([x, y]) => new THREE.Vector2(x, y)),
      24,
    ),
    [],
  );
  const sleeve = kit.shirt;

  // Swap the primitive body for the sculpted Blender parts once they load, keeping every joint
  // (and so every dive, save, run-up and kick animation) exactly as it was.
  useLayoutEffect(() => {
    const r = root.current;
    if (!models || !r || !torso.current || !head.current) return;
    const tag = kit.gloves ? "Keeper" : "Striker";
    const joints: Record<string, THREE.Object3D | null> = {
      hips: r,
      torso: torso.current,
      head: head.current,
    };
    const originals: THREE.Mesh[] = [];
    r.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && !mesh.userData.sculpted) originals.push(mesh);
    });
    const added: THREE.Mesh[] = [];
    for (const slot of PART_SLOTS) {
      const source = modelNode(models, tag + "_" + slot.part);
      if (!source) continue;
      let parent: THREE.Object3D | null;
      if (slot.joint === "arms" || slot.joint === "elbows" || slot.joint === "legs" || slot.joint === "knees") {
        const list = slot.joint === "arms" ? arms : slot.joint === "elbows" ? elbows : slot.joint === "legs" ? legs : knees;
        parent = list[slot.index ?? 0]!.current;
      } else {
        parent = joints[slot.joint] ?? null;
      }
      if (!parent) continue;
      const mesh = source.clone(true);
      cloneMaterials(mesh, (std) => {
        std.envMapIntensity = 0.8;
        if (std.name.endsWith("Gloves")) {
          std.emissive = new THREE.Color(kit.gloves ?? "#ffffff");
          std.emissiveIntensity = 0.12;
        }
      });
      mesh.traverse((node) => { node.userData.sculpted = true; });
      mesh.position.set(...slot.position);
      if (slot.mirror) mesh.scale.x = -1;
      parent.add(mesh);
      added.push(mesh as THREE.Mesh);
    }
    if (added.length === 0) return;
    for (const mesh of originals) mesh.visible = false;
    return () => {
      for (const mesh of added) {
        mesh.parent?.remove(mesh);
        mesh.traverse((node) => {
          const m = node as THREE.Mesh;
          if (!m.isMesh) return;
          for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat.dispose();
        });
      }
      for (const mesh of originals) mesh.visible = true;
    };
    // The rig refs are stable for the life of the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, kit]);

  return (
    <group ref={root}>
      {/* shorts */}
      <mesh position={[0, -0.02, 0]} scale={[1, 1, 0.72]} castShadow>
        <cylinderGeometry args={[0.168, 0.19, 0.22, 20]} />
        <meshStandardMaterial color={kit.shorts} roughness={0.75} />
      </mesh>
      <group ref={torso}>
        <mesh geometry={chest} position={[0, 0.07, 0]} scale={[1.06, 1, 0.68]} castShadow>
          <meshStandardMaterial color={kit.shirt} roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.4, 0]} scale={[1.04, 1, 0.72]}>
          <cylinderGeometry args={[0.226, 0.212, 0.075, 24, 1, true]} />
          <meshStandardMaterial color={kit.trim} roughness={0.55} />
        </mesh>
        {kit.number ? (
          <group position={[0, 0.33, -0.158]}>
            {[[-0.05, 0, 0.026, 0.15], [0.03, 0.062, 0.07, 0.026], [0.03, -0.062, 0.07, 0.026], [0.006, 0, 0.026, 0.15], [0.056, 0, 0.026, 0.15]].map(([x, y, w, h], i) => (
              <mesh key={i} position={[-x!, y!, 0]}>
                <boxGeometry args={[w!, h!, 0.012]} />
                <meshBasicMaterial color={kit.trim} />
              </mesh>
            ))}
          </group>
        ) : null}
        <group ref={head} position={[0, 0.74, 0]}>
          <mesh position={[0, 0.02, 0]}>
            <cylinderGeometry args={[0.052, 0.062, 0.12, 12]} />
            <meshStandardMaterial color={kit.skin} roughness={0.8} />
          </mesh>
          <mesh position={[0, 0.16, 0]} scale={[0.92, 1.08, 0.96]} castShadow>
            <sphereGeometry args={[0.122, 24, 18]} />
            <meshStandardMaterial color={kit.skin} roughness={0.75} />
          </mesh>
          <mesh position={[0, 0.195, -0.004]} rotation={[-0.25, 0, 0]} scale={[0.96, 1, 1.02]}>
            <sphereGeometry args={[0.129, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.52]} />
            <meshStandardMaterial color={kit.hair} roughness={0.9} />
          </mesh>
          {[-1, 1].map((side) => (
            <mesh key={side} position={[side * 0.042, 0.175, 0.11]}>
              <sphereGeometry args={[0.013, 8, 8]} />
              <meshBasicMaterial color="#160e0a" />
            </mesh>
          ))}
        </group>
        {[-1, 1].map((side, index) => (
          <group key={side} ref={arms[index]} position={[side * 0.235, 0.57, 0]}>
            <Limb radius={0.072} length={0.16} color={sleeve} y={-0.09} />
            <Limb radius={0.052} length={0.14} color={kit.gloves ? sleeve : kit.skin} y={-0.22} />
            <group ref={elbows[index]} position={[0, -0.3, 0]}>
              <Limb radius={0.047} length={0.22} color={kit.gloves ? sleeve : kit.skin} y={-0.13} />
              {kit.gloves ? (
                <mesh position={[0, -0.33, 0]} scale={[1, 1.2, 0.65]} castShadow>
                  <sphereGeometry args={[0.092, 16, 12]} />
                  <meshStandardMaterial color={kit.gloves} emissive={kit.gloves} emissiveIntensity={0.18} roughness={0.5} />
                </mesh>
              ) : (
                <mesh position={[0, -0.3, 0]}>
                  <sphereGeometry args={[0.05, 12, 10]} />
                  <meshStandardMaterial color={kit.skin} roughness={0.8} />
                </mesh>
              )}
            </group>
          </group>
        ))}
      </group>
      {[-1, 1].map((side, index) => (
        <group key={side} ref={legs[index]} position={[side * 0.105, -0.04, 0]}>
          <Limb radius={0.092} length={0.16} color={kit.shorts} y={-0.11} />
          <Limb radius={0.072} length={0.14} color={kit.skin} y={-0.3} />
          <group ref={knees[index]} position={[0, -0.43, 0]}>
            <Limb radius={0.067} length={0.27} color={kit.socks} y={-0.19} />
            <mesh position={[0, -0.04, 0]}>
              <cylinderGeometry args={[0.072, 0.072, 0.04, 16]} />
              <meshStandardMaterial color={kit.trim} />
            </mesh>
            <mesh position={[0, -0.41, 0.055]} rotation={[Math.PI / 2, 0, 0]} castShadow>
              <capsuleGeometry args={[0.062, 0.14, 6, 12]} />
              <meshStandardMaterial color={kit.boots} roughness={0.35} metalness={0.2} />
            </mesh>
          </group>
        </group>
      ))}
    </group>
  );
});

const KEEPER_KIT: Kit = { shirt: "#ff6a13", trim: "#2a0f4a", shorts: "#1b1036", socks: "#ff6a13", boots: "#f4f4f4", skin: "#c98d63", hair: "#1d130d", gloves: "#e8ff3d" };
const STRIKER_KIT: Kit = { shirt: "#b30f24", trim: "#ffc94d", shorts: "#f2efe6", socks: "#b30f24", boots: "#ffc94d", skin: "#a9714c", hair: "#0d0907", number: true };

function pose(rig: Rig, arm: [number, number][], elbow: number[], leg: [number, number][], knee: number[]) {
  for (let i = 0; i < 2; i += 1) {
    rig.arms[i]!.rotation.set(arm[i]![0], 0, arm[i]![1]);
    rig.elbows[i]!.rotation.set(elbow[i]!, 0, 0);
    rig.legs[i]!.rotation.set(leg[i]![0], 0, leg[i]![1]);
    rig.knees[i]!.rotation.set(knee[i]!, 0, 0);
  }
}

const mix = THREE.MathUtils.lerp;

function animateKeeper(rig: Rig, game: Game) {
  const t = game.clock;
  const shot = game.shot;
  let since = -1;
  if (game.phase === "flight") since = game.timer;
  // Hold the dive where the ball was met while the result plays.
  if ((game.phase === "result" || game.phase === "over") && shot) since = shot.seconds + Math.min(game.timer, 0.12);
  if (since >= 0 && shot) {
    const reach = diveReach(shot, since);
    const { hip, angle } = keeperRig(shot.dive, reach);
    const landing = game.phase === "flight" ? 0 : THREE.MathUtils.smoothstep(game.timer, 0.25, 0.75);
    const side = Math.min(1, Math.abs(shot.dive.x) / 1.6);
    rig.root.position.set(hip.x, mix(hip.y, side > 0.4 ? 0.36 : 0.86, landing), 0.45);
    rig.root.rotation.z = -mix(angle, side > 0.4 ? Math.sign(shot.dive.x) * 1.45 : 0, landing);
    rig.torso.rotation.x = 0;
    const low = shot.dive.y < 0.9 && side < 0.4;
    // Arms sweep from the ready position to straight overhead.
    const up = low ? 0.7 : mix(0.75, 2.95, reach);
    pose(
      rig,
      [[low ? -0.9 : -0.1, -up], [low ? -0.9 : -0.1, up]],
      [low ? -0.3 : -0.05, low ? -0.3 : -0.05],
      [[low ? -1 * reach : 0.1, -0.12 - 0.25 * side * reach], [low ? -1 * reach : -0.25 * reach, 0.12 + 0.3 * side * reach]],
      [low ? 1.8 * reach : 0.2 + 0.5 * reach, low ? 1.8 * reach : 0.15],
    );
    return;
  }
  // Ready stance: knees bent, arms out, shifting along the line. Jumps as the run-up ends.
  const shuffle = game.phase === "aim" || game.phase === "charging" ? Math.sin(t * 1.9) * 0.22 : 0;
  const hop = Math.abs(Math.sin(t * 3.8)) * 0.035;
  rig.root.position.set(shuffle, 0.86 + hop, 0.45);
  rig.root.rotation.z = Math.sin(t * 1.9) * 0.03;
  rig.torso.rotation.x = 0.28;
  pose(rig, [[-0.45, -0.95], [-0.45, 0.95]], [-0.75, -0.75], [[-0.55, -0.28], [-0.55, 0.28]], [0.95, 0.95]);
}

function animateStriker(rig: Rig, game: Game) {
  const t = game.clock;
  const waiting = game.phase === "aim" || game.phase === "charging" || game.phase === "ready";
  const run = waiting ? 0 : game.phase === "runup" ? Math.min(1, game.timer / RUNUP_SECONDS) : 1;
  const from = { x: -1.55, z: SPOT_Z + 2.1 };
  const to = { x: -0.82, z: SPOT_Z + 0.3 };
  const x = mix(from.x, to.x, run);
  const z = mix(from.z, to.z, run);
  const heading = Math.atan2(-x * 0.6 + 0.4, -(z - SPOT_Z + 1.4));
  rig.root.rotation.set(0, heading, 0);
  const stride = Math.sin(run * Math.PI * 3.5);
  const bob = waiting ? Math.sin(t * 2.4) * 0.012 : Math.abs(stride) * 0.07 * (run < 0.95 ? 1 : 0);
  rig.root.position.set(x, 0.95 + bob, z);
  if (waiting) {
    rig.torso.rotation.x = 0.06;
    pose(rig, [[0, -0.22], [0, 0.22]], [-0.2, -0.2], [[0, -0.1], [0, 0.1]], [0.05, 0.05]);
  } else if (game.phase === "runup" && run < 0.82) {
    rig.torso.rotation.x = 0.2;
    pose(rig, [[stride * 0.9, -0.25], [-stride * 0.9, 0.25]], [-1, -1], [[-stride * 0.85, 0], [stride * 0.85, 0]], [Math.max(0, stride) * 1.2 + 0.15, Math.max(0, -stride) * 1.2 + 0.15]);
  } else {
    // Plant the left foot and swing the right leg through the ball.
    const swing = game.phase === "runup" ? (run - 0.82) / 0.18 : 1;
    const settle = game.phase === "runup" ? 0 : THREE.MathUtils.smoothstep(game.phase === "flight" ? game.timer : 1, 0.15, 0.8);
    rig.torso.rotation.x = 0.12 - 0.2 * swing * (1 - settle);
    pose(
      rig,
      [[-0.3, -0.9 * (1 - settle) - 0.2], [0.4, 0.7 * (1 - settle) + 0.2]],
      [-0.5, -0.5],
      [[0.1, -0.08], [mix(0.9, -1.25, swing) * (1 - settle), 0.08]],
      [0.15, mix(1.4, 0.1, swing) * (1 - settle)],
    );
  }
}

// ---------- stadium ----------

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

type Fan = { x: number; y: number; z: number; phase: number };
const ROWS = 7;

function Crowd({ game }: { game: Game }) {
  const bodies = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);
  const fans = useMemo(() => {
    const random = seeded(77);
    const list: Fan[] = [];
    const add = (x: number, y: number, z: number) => list.push({ x, y, z, phase: random() * 6.3 });
    for (let row = 0; row < ROWS; row += 1) {
      const y = 1.15 + row * 0.55;
      for (let x = -23; x <= 23; x += 0.56) add(x + (random() - 0.5) * 0.18, y, -7.4 - row * 0.85);
      for (const side of [-1, 1]) {
        for (let z = -6; z <= 12; z += 0.62) add(side * (18 + row * 0.85), y, z + (random() - 0.5) * 0.18);
      }
    }
    return list;
  }, []);
  const temp = useMemo(() => new THREE.Object3D(), []);
  const place = (time: number, cheer: number) => {
    const body = bodies.current;
    const head = heads.current;
    if (!body || !head) return;
    fans.forEach((fan, i) => {
      const jump = cheer * Math.max(0, Math.sin(time * 9 + fan.phase)) * 0.26 + Math.sin(time * 1.3 + fan.phase) * 0.015;
      temp.position.set(fan.x, fan.y + jump, fan.z);
      temp.scale.set(1, 1 + cheer * 0.18, 1);
      temp.updateMatrix();
      body.setMatrixAt(i, temp.matrix);
      temp.position.y += 0.38 + cheer * 0.06;
      temp.scale.set(1, 1, 1);
      temp.updateMatrix();
      head.setMatrixAt(i, temp.matrix);
    });
    body.instanceMatrix.needsUpdate = true;
    head.instanceMatrix.needsUpdate = true;
  };
  useLayoutEffect(() => {
    const random = seeded(5);
    const shirts = ["#c8102e", "#f2f2f2", "#ffb81c", "#00843d", "#1d4f91", "#6a1b9a", "#222831", "#e35205"];
    const skins = ["#f1c7a3", "#c68642", "#8d5524", "#e0ac69", "#5c3a24"];
    const color = new THREE.Color();
    const haze = new THREE.Color("#12503f");
    fans.forEach((_, i) => {
      bodies.current!.setColorAt(i, color.set(shirts[Math.floor(random() * shirts.length)]!).lerp(haze, 0.35).multiplyScalar(0.2 + random() * 0.32));
      heads.current!.setColorAt(i, color.set(skins[Math.floor(random() * skins.length)]!).lerp(haze, 0.3).multiplyScalar(0.38));
    });
    bodies.current!.instanceColor!.needsUpdate = true;
    heads.current!.instanceColor!.needsUpdate = true;
    place(0, 0);
  }, [fans]);
  const wasCheering = useRef(false);
  const tick = useRef(0);
  useFrame(() => {
    const cheer = cheerLevel(game);
    tick.current += 1;
    // Idle sway only needs a few updates a second.
    if (cheer > 0 || wasCheering.current || tick.current % 6 === 0) place(game.clock, cheer);
    wasCheering.current = cheer > 0;
  });
  return (
    <group>
      <instancedMesh ref={bodies} args={[undefined, undefined, fans.length]} frustumCulled={false}>
        <capsuleGeometry args={[0.19, 0.22, 3, 8]} />
        <meshLambertMaterial />
      </instancedMesh>
      <instancedMesh ref={heads} args={[undefined, undefined, fans.length]} frustumCulled={false}>
        <sphereGeometry args={[0.12, 8, 6]} />
        <meshLambertMaterial />
      </instancedMesh>
    </group>
  );
}

/** Camera flashes popping around the stand, many more after a goal. */
function Flashes({ game }: { game: Game }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const temp = useMemo(() => new THREE.Object3D(), []);
  const random = useMemo(() => seeded(913), []);
  const spots = useMemo(
    () => Array.from({ length: 40 }, () => {
      const row = Math.floor(random() * ROWS);
      return { x: (random() - 0.5) * 30, y: 1.5 + row * 0.55, z: -7.1 - row * 0.85, phase: random() * 40, rate: 0.5 + random() };
    }),
    [random],
  );
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const cheer = cheerLevel(game);
    spots.forEach((spot, i) => {
      const lit = Math.max(0, Math.sin(game.clock * spot.rate * (cheer > 0 ? 9 : 1.4) + spot.phase) - (cheer > 0 ? 0.8 : 0.985)) * (cheer > 0 ? 5 : 66);
      temp.position.set(spot.x, spot.y, spot.z);
      temp.scale.setScalar(lit);
      temp.updateMatrix();
      m.setMatrixAt(i, temp.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, 40]} frustumCulled={false}>
      <circleGeometry args={[0.08, 8]} />
      <meshBasicMaterial color="#ffffff" toneMapped={false} />
    </instancedMesh>
  );
}

function cheerLevel(game: Game) {
  if ((game.phase === "result" || game.phase === "over") && game.last?.outcome === "goal") {
    return game.phase === "over" ? 0.45 : Math.max(0, 1 - game.timer / 2.4);
  }
  return 0;
}

function Glow({ position, size, tint, strength }: { position: [number, number, number]; size: number; tint: string; strength: number }) {
  const uniforms = useMemo(() => ({ tint: { value: new THREE.Color(tint) }, strength: { value: strength } }), [tint, strength]);
  return (
    <mesh position={position}>
      <planeGeometry args={[size, size]} />
      <shaderMaterial uniforms={uniforms} vertexShader={worldVertex} fragmentShader={glowFragment} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </mesh>
  );
}

function Floodlight({ x, y, z }: { x: number; y: number; z: number }) {
  return (
    <group position={[x, y, z]}>
      <mesh position={[0, -y / 2, -0.15]}>
        <cylinderGeometry args={[0.1, 0.16, y, 8]} />
        <meshStandardMaterial color="#27323d" />
      </mesh>
      <mesh>
        <boxGeometry args={[2.5, 1.25, 0.18]} />
        <meshStandardMaterial color="#141b24" />
      </mesh>
      {[0, 1, 2].map((row) =>
        [0, 1, 2, 3, 4].map((col) => (
          <mesh key={row + "-" + col} position={[-0.96 + col * 0.48, -0.36 + row * 0.36, 0.11]}>
            <circleGeometry args={[0.14, 10]} />
            <meshBasicMaterial color="#f4fbff" toneMapped={false} />
          </mesh>
        )),
      )}
      <Glow position={[0, 0, 0.3]} size={10} tint="#bfe9ff" strength={0.75} />
    </group>
  );
}

/** Night-stadium reflections for the aluminium goal, glossy ball and players, baked once into an environment map. */
function useStadiumEnvironment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    try {
      const studio = new THREE.Scene();
      studio.background = new THREE.Color("#030814");
      const hdr = (color: string, strength: number) => new THREE.Color(color).multiplyScalar(strength);
      const panel = (color: string, strength: number, w: number, h: number, x: number, y: number, z: number) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: hdr(color, strength), side: THREE.DoubleSide }));
        mesh.position.set(x, y, z);
        mesh.lookAt(0, 0, 0);
        studio.add(mesh);
      };
      // Floodlight banks high behind each corner, a cool night sky overhead and the green pitch below.
      panel("#f2f8ff", 7, 3.2, 1.8, -12, 12, -10);
      panel("#f2f8ff", 7, 3.2, 1.8, 12, 12, -10);
      panel("#eaf3ff", 3.5, 4, 1.2, -8, 11, 12);
      panel("#eaf3ff", 3.5, 4, 1.2, 8, 11, 12);
      panel("#6f8fc8", 0.6, 30, 30, 0, 16, 0);
      panel("#1f7a3a", 0.5, 30, 30, 0, -10, 0);
      panel("#ffb347", 0.9, 24, 0.8, 0, 2, -14);
      const pmrem = new THREE.PMREMGenerator(gl);
      target = pmrem.fromScene(studio, 0.04);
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

function Stadium({ game }: { game: Game }) {
  const model = useModel(stadiumModel);
  const sculpted = useMemo(() => {
    if (!model) return null;
    const clone = model.clone(true);
    clone.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        std.envMapIntensity = 0.7;
        if (std.name === "LampGlass") {
          std.emissive = new THREE.Color("#eaf4ff");
          std.emissiveIntensity = 4.5;
          std.toneMapped = true;
        } else if (std.name === "BoardLed") {
          std.emissive = new THREE.Color("#39c6ff");
          std.emissiveIntensity = 1.6;
        }
      }
    });
    // Line the modelled tiers up with the existing crowd rows.
    const stands = clone.getObjectByName("StadiumStands");
    if (stands) stands.position.y = 0.225;
    return clone;
  }, [model]);
  const boards = useMemo(() => ({ time: { value: 0 }, cheer: { value: 0 } }), []);
  useFrame(() => {
    boards.time.value = game.clock;
    boards.cheer.value = cheerLevel(game);
  });
  const board = (position: [number, number, number], rotation: number, width: number) => (
    <mesh position={position} rotation={[0, rotation, 0]}>
      <planeGeometry args={[width, 0.95]} />
      <shaderMaterial uniforms={boards} vertexShader={worldVertex} fragmentShader={boardFragment} />
    </mesh>
  );
  return (
    <group>
      <mesh position={[0, 10, -30]}>
        <planeGeometry args={[140, 60]} />
        <shaderMaterial vertexShader={worldVertex} fragmentShader={skyFragment} />
      </mesh>
      {board([0, 0.48, -5.6], 0, 36)}
      {board([-15.5, 0.48, 3], Math.PI / 2, 18)}
      {board([15.5, 0.48, 3], -Math.PI / 2, 18)}
      {sculpted ? <primitive object={sculpted} /> : null}
      {/* concrete steps under the crowd */}
      {sculpted ? null : Array.from({ length: ROWS }, (_, row) => (
        <group key={row}>
          <mesh position={[0, 0.5 + row * 0.55, -7.45 - row * 0.85]}>
            <boxGeometry args={[47, 0.55, 0.8]} />
            <meshLambertMaterial color="#111d26" />
          </mesh>
          {[-1, 1].map((side) => (
            <mesh key={side} position={[side * (18.05 + row * 0.85), 0.5 + row * 0.55, 3]}>
              <boxGeometry args={[0.8, 0.55, 19]} />
              <meshLambertMaterial color="#111d26" />
            </mesh>
          ))}
        </group>
      ))}
      {/* roof with a gold edge */}
      <mesh position={[0, 5.75, -13.6]}>
        <boxGeometry args={[48, 0.3, 3]} />
        <meshStandardMaterial color="#0a1118" />
      </mesh>
      <mesh position={[0, 5.6, -12.05]}>
        <boxGeometry args={[48, 0.07, 0.07]} />
        <meshBasicMaterial color="#ffc247" toneMapped={false} />
      </mesh>
      {Array.from({ length: 17 }, (_, i) => (
        <Glow key={i} position={[-20 + i * 2.5, 5.48, -11.95]} size={1.1} tint="#fff1c4" strength={0.9} />
      ))}
      {sculpted ? (
        <>
          {[-1, 1].map((s) => (
            <group key={s}>
              <Glow position={[s * 9.8, 6.6, -12.6]} size={7} tint="#dceeff" strength={0.55} />
              <Glow position={[s * 9.8, 6.6, -12.6]} size={2.6} tint="#ffffff" strength={0.9} />
            </group>
          ))}
        </>
      ) : (
        <>
          <Floodlight x={-9.4} y={7.6} z={-13} />
          <Floodlight x={9.4} y={7.6} z={-13} />
        </>
      )}
      <Flashes game={game} />
      <Glow position={[0, 7, -20]} size={34} tint="#1fae7c" strength={0.22} />
      <Crowd game={game} />
    </group>
  );
}

// ---------- goal, ball, aiming ----------

type NetUniforms = { hit: { value: THREE.Vector3 }; since: { value: number } };

/** Makes the sculpted net cords ripple where the ball hits, the same wave the old net shader drew. */
function netRipple(material: THREE.Material, uniforms: NetUniforms) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.hit = uniforms.hit;
    shader.uniforms.since = uniforms.since;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec3 hit;\nuniform float since;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        {
          vec4 netWorld = modelMatrix * vec4(transformed, 1.0);
          float nd = distance(netWorld.xyz, hit);
          float wave = since < 3.0 ? exp(-nd * nd * 1.6) * exp(-since * 2.2) * cos(since * 14.0) : 0.0;
          transformed.z -= wave * 0.55;
        }`,
      );
  };
  material.customProgramCacheKey = () => "penalty-net-ripple";
}

function Goal({ game }: { game: Game }) {
  const model = useModel(goalModel);
  const uniforms = useMemo(() => {
    const make = (x: number, y: number) => ({ cells: { value: new THREE.Vector2(x, y) }, hit: { value: new THREE.Vector3() }, since: { value: 10 } });
    return { back: make(52, 18), side: make(14, 18), top: make(52, 14) };
  }, []);
  const ripple = useMemo<NetUniforms>(() => ({ hit: { value: new THREE.Vector3() }, since: { value: 10 } }), []);
  const sculpted = useMemo(() => {
    if (!model) return null;
    const frame = modelNode(model, "GoalFrame");
    const net = modelNode(model, "GoalNet");
    if (!frame || !net) return null;
    const frameMesh = frame.clone(true);
    cloneMaterials(frameMesh, (m) => { (m as THREE.MeshPhysicalMaterial).envMapIntensity = 1.35; });
    const netMesh = net.clone(true);
    cloneMaterials(netMesh, (m) => {
      m.envMapIntensity = 0.6;
      netRipple(m, ripple);
    });
    netMesh.traverse((node) => { node.frustumCulled = false; });
    return { frameMesh, netMesh };
  }, [model, ripple]);
  useFrame(() => {
    for (const u of Object.values(uniforms)) {
      u.hit.value.set(game.netHit.x, game.netHit.y, -NET_DEPTH);
      u.since.value = game.clock - game.netHit.time;
    }
    ripple.hit.value.set(game.netHit.x, game.netHit.y, -NET_DEPTH);
    ripple.since.value = game.clock - game.netHit.time;
  });
  if (sculpted) {
    return (
      <group>
        <primitive object={sculpted.frameMesh} />
        <primitive object={sculpted.netMesh} />
      </group>
    );
  }
  const net = (u: (typeof uniforms)["back"]) => (
    <shaderMaterial uniforms={u} vertexShader={netVertex} fragmentShader={netFragment} transparent depthWrite={false} side={THREE.DoubleSide} />
  );
  const frame = <meshStandardMaterial color="#f7f8fb" emissive="#8b96a6" emissiveIntensity={0.35} roughness={0.25} metalness={0.3} />;
  return (
    <group>
      {[-GOAL_HALF, GOAL_HALF].map((x) => (
        <mesh key={x} position={[x, GOAL_HEIGHT / 2, 0]} castShadow>
          <cylinderGeometry args={[0.075, 0.075, GOAL_HEIGHT, 16]} />
          {frame}
        </mesh>
      ))}
      <mesh position={[0, GOAL_HEIGHT, 0]} rotation={[0, 0, Math.PI / 2]} castShadow>
        <cylinderGeometry args={[0.075, 0.075, GOAL_HALF * 2 + 0.15, 16]} />
        {frame}
      </mesh>
      {[-GOAL_HALF, GOAL_HALF].map((x) => (
        <group key={x}>
          <mesh position={[x, GOAL_HEIGHT, -NET_DEPTH / 2]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.035, 0.035, NET_DEPTH, 8]} />
            {frame}
          </mesh>
          <mesh position={[x, GOAL_HEIGHT / 2, -NET_DEPTH]}>
            <cylinderGeometry args={[0.035, 0.035, GOAL_HEIGHT, 8]} />
            {frame}
          </mesh>
          <mesh position={[x, GOAL_HEIGHT / 2, -NET_DEPTH / 2]} rotation={[0, Math.PI / 2, 0]}>
            <planeGeometry args={[NET_DEPTH, GOAL_HEIGHT]} />
            {net(uniforms.side)}
          </mesh>
        </group>
      ))}
      <mesh position={[0, GOAL_HEIGHT / 2, -NET_DEPTH]}>
        <planeGeometry args={[GOAL_HALF * 2, GOAL_HEIGHT, 80, 28]} />
        {net(uniforms.back)}
      </mesh>
      <mesh position={[0, GOAL_HEIGHT, -NET_DEPTH / 2]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[GOAL_HALF * 2, NET_DEPTH]} />
        {net(uniforms.top)}
      </mesh>
    </group>
  );
}

function CrownTarget({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const hit = game.phase === "result" && game.last?.crown;
    g.visible = game.phase !== "over" && game.phase !== "ready" && (game.phase !== "result" || Boolean(hit));
    g.position.set(game.crown.x, game.crown.y, 0.02);
    const pulse = 1 + Math.sin(game.clock * 4) * 0.05;
    g.scale.setScalar(hit ? 1 + game.timer * 0.8 : pulse);
  });
  const gold = <meshBasicMaterial color="#ffc93c" toneMapped={false} />;
  return (
    <group ref={group}>
      <mesh>
        <torusGeometry args={[0.42, 0.028, 10, 48]} />
        {gold}
      </mesh>
      <Glow position={[0, 0, -0.01]} size={1.35} tint="#ffb627" strength={0.55} />
      <group position={[0, -0.04, 0]}>
        <mesh position={[0, -0.08, 0]}>
          <boxGeometry args={[0.34, 0.07, 0.03]} />
          {gold}
        </mesh>
        {[-0.13, 0, 0.13].map((x) => (
          <group key={x} position={[x, x === 0 ? 0.07 : 0.05, 0]}>
            <mesh>
              <coneGeometry args={[0.07, x === 0 ? 0.24 : 0.2, 4]} />
              {gold}
            </mesh>
            <mesh position={[0, x === 0 ? 0.14 : 0.12, 0]}>
              <sphereGeometry args={[0.03, 8, 8]} />
              <meshBasicMaterial color="#ff4d5e" toneMapped={false} />
            </mesh>
          </group>
        ))}
      </group>
    </group>
  );
}

/** The aim marker. Its ring shows how far the ball may stray at the current power. */
function Reticle({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const colour = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    // Drawing is the only shooting mode, so the old aiming reticle never shows; the drawn path has its own target ring.
    g.visible = false;
    g.position.set(game.aim.x, game.aim.y, 0.14);
    const power = game.phase === "charging" ? game.power : 0.7;
    ring.current!.scale.setScalar(0.12 + spread(power));
    ring.current!.rotation.z = game.clock;
    colour.current!.color.set(power > 0.86 ? "#ff4636" : power >= 0.58 && game.phase === "charging" ? "#59ff9c" : "#ffffff");
  });
  return (
    <group ref={group} renderOrder={5}>
      <mesh ref={ring}>
        <ringGeometry args={[0.86, 1, 40, 1]} />
        <meshBasicMaterial ref={colour} transparent opacity={0.95} depthTest={false} toneMapped={false} />
      </mesh>
      {[0, 1, 2, 3].map((i) => (
        <mesh key={i} rotation={[0, 0, (i * Math.PI) / 2]} position={[Math.cos((i * Math.PI) / 2) * 0.12, Math.sin((i * Math.PI) / 2) * 0.12, 0]}>
          <planeGeometry args={[0.13, 0.035]} />
          <meshBasicMaterial color="#ffe28a" transparent depthTest={false} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

const PATH_SEGMENTS = 56;

/**
 * The locked drawn shot, shown in the stadium itself: a glowing ribbon from the ball to the
 * target that bends the way the stroke did, with a pulsing target ring where it lands.
 */
function DrawnPath({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null);
  const glow = useRef<THREE.Mesh>(null);
  const core = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const halo = useRef<THREE.Mesh>(null);
  const geometry = useMemo(() => {
    const make = () => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array((PATH_SEGMENTS + 1) * 2 * 3), 3));
      const index: number[] = [];
      for (let i = 0; i < PATH_SEGMENTS; i += 1) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      g.setIndex(index);
      return g;
    };
    return { glow: make(), core: make() };
  }, []);
  const fill = (g: THREE.BufferGeometry, curve: number, tx: number, ty: number, width: number) => {
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= PATH_SEGMENTS; i += 1) {
      const s = i / PATH_SEGMENTS;
      pts.push(new THREE.Vector3(
        tx * s + curlAt(curve, s),
        BALL_RADIUS + (ty - BALL_RADIUS) * s + 0.12 * Math.sin(Math.PI * s),
        SPOT_Z * (1 - s) + 0.02,
      ));
    }
    for (let i = 0; i <= PATH_SEGMENTS; i += 1) {
      const prev = pts[Math.max(0, i - 1)]!;
      const next = pts[Math.min(PATH_SEGMENTS, i + 1)]!;
      const dir = new THREE.Vector3().subVectors(next, prev);
      const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
      const taper = width * (1 - 0.55 * (i / PATH_SEGMENTS));
      const a = pts[i]!.clone().addScaledVector(side, taper);
      const b = pts[i]!.clone().addScaledVector(side, -taper);
      pos.setXYZ(i * 2, a.x, a.y + 0.01, a.z);
      pos.setXYZ(i * 2 + 1, b.x, b.y + 0.01, b.z);
    }
    pos.needsUpdate = true;
  };
  const key = useRef("");
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const path = game.draw.path;
    const show = game.draw.mode === "locked" && Boolean(path?.ready) && (game.phase === "aim" || game.phase === "charging" || game.phase === "runup");
    g.visible = show;
    if (!show || !path) return;
    const k = path.curve + "|" + path.target.x.toFixed(3) + "|" + path.target.y.toFixed(3);
    if (k !== key.current) {
      key.current = k;
      fill(geometry.glow, path.curve, path.target.x, path.target.y, 0.2);
      fill(geometry.core, path.curve, path.target.x, path.target.y, 0.055);
    }
    const pulse = 0.5 + 0.5 * Math.sin(game.clock * 5);
    ring.current!.position.set(path.target.x, path.target.y, 0.16);
    ring.current!.scale.setScalar(1 + pulse * 0.12);
    halo.current!.position.set(path.target.x, path.target.y, 0.15);
    (halo.current!.material as THREE.MeshBasicMaterial).opacity = 0.18 + pulse * 0.2;
    (glow.current!.material as THREE.MeshBasicMaterial).opacity = 0.22 + pulse * 0.12;
    const colour = Math.abs(path.curve) > 0 ? "#5fe3ff" : "#ffe08a";
    (core.current!.material as THREE.MeshBasicMaterial).color.set(colour);
    (ring.current!.material as THREE.MeshBasicMaterial).color.set(colour);
  });
  return (
    <group ref={group} visible={false}>
      <mesh ref={glow} geometry={geometry.glow} frustumCulled={false} renderOrder={4}>
        <meshBasicMaterial color="#39c6ff" transparent opacity={0.3} depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={core} geometry={geometry.core} frustumCulled={false} renderOrder={5}>
        <meshBasicMaterial color="#5fe3ff" transparent opacity={0.95} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <mesh ref={halo} renderOrder={5}>
        <circleGeometry args={[0.42, 40]} />
        <meshBasicMaterial color="#5fe3ff" transparent opacity={0.25} depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={ring} renderOrder={6}>
        <ringGeometry args={[0.3, 0.38, 48]} />
        <meshBasicMaterial color="#5fe3ff" transparent opacity={0.95} depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  );
}

function Ball({ game }: { game: Game }) {
  const ball = useRef<THREE.Mesh>(null);
  const model = useModel(ballModel);
  const sculpted = useMemo(() => {
    if (!model) return null;
    const source = modelNode(model, "MatchBall");
    if (!source) return null;
    const copy = source.clone(true);
    cloneMaterials(copy, (m) => { m.envMapIntensity = 1.25; });
    return copy;
  }, [model]);
  const shadow = useRef<THREE.Mesh>(null);
  const trail = useRef<THREE.InstancedMesh>(null);
  const history = useRef<THREE.Vector3[]>([]);
  const temp = useMemo(() => new THREE.Object3D(), []);
  useFrame((_, dt) => {
    const b = ball.current;
    if (!b) return;
    b.position.set(game.ball.x, game.ball.y, game.ball.z);
    if (game.phase === "flight" || game.loose) {
      const speed = game.phase === "flight" ? 20 : Math.min(14, Math.hypot(game.velocity.x, game.velocity.z) * 3);
      b.rotation.x -= speed * dt;
      const curve = game.phase === "flight" || game.loose ? game.shot?.curve ?? 0 : 0;
      // A curled ball spins around its upright axis, the way a side-foot strike wraps it.
      if (Math.abs(curve) > 0.05) b.rotation.y += curve * 9 * dt;
      else b.rotation.y += speed * dt * 0.25;
    }
    shadow.current!.position.set(game.ball.x, 0.012, game.ball.z);
    shadow.current!.scale.setScalar(Math.max(0.4, 1 - game.ball.y * 0.22));
    // A gold streak behind well-struck kicks.
    const list = history.current;
    const curved = Math.abs(game.shot?.curve ?? 0) > 0.05;
    if (game.phase === "flight" && game.power > 0.55 && !curved) list.unshift(b.position.clone());
    else list.pop();
    if (list.length > 14) list.length = 14;
    const mesh = trail.current!;
    const trailMaterial = mesh.material as THREE.MeshBasicMaterial;
    trailMaterial.color.set(curved ? "#7ff0ff" : "#ffe08a");
    trailMaterial.opacity = curved ? 0.5 : 0.32;
    const count = curved ? 22 : 14;
    if (list.length > count) list.length = count;
    for (let i = 0; i < 22; i += 1) {
      const point = list[i + 1];
      temp.position.copy(point ?? b.position);
      temp.scale.setScalar(point && i < count ? BALL_RADIUS * (0.8 - i * (curved ? 0.03 : 0.05)) : 0);
      temp.updateMatrix();
      mesh.setMatrixAt(i, temp.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });
  return (
    <group>
      <mesh ref={shadow} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[BALL_RADIUS * 1.25, 24]} />
        <meshBasicMaterial color="#000000" transparent opacity={0.45} depthWrite={false} />
      </mesh>
      <instancedMesh ref={trail} args={[undefined, undefined, 22]} frustumCulled={false}>
        <sphereGeometry args={[1, 10, 8]} />
        <meshBasicMaterial color="#ffe08a" transparent opacity={0.32} depthWrite={false} toneMapped={false} />
      </instancedMesh>
      <CurlTrail game={game} />
      {sculpted ? (
        <primitive ref={ball} object={sculpted} />
      ) : (
        <mesh ref={ball}>
          <sphereGeometry args={[BALL_RADIUS, 48, 32]} />
          <shaderMaterial vertexShader={ballVertex} fragmentShader={ballFragment} />
        </mesh>
      )}
    </group>
  );
}

const CURL_TRAIL = 40;

/** A continuous luminous ribbon behind a curved shot, sampled along its flight so it stays smooth at any frame rate. */
function CurlTrail({ game }: { game: Game }) {
  const glow = useRef<THREE.Mesh>(null);
  const core = useRef<THREE.Mesh>(null);
  const fade = useRef(0);
  const make = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array((CURL_TRAIL + 1) * 2 * 3), 3));
    const index: number[] = [];
    for (let i = 0; i < CURL_TRAIL; i += 1) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    g.setIndex(index);
    return g;
  };
  const geometry = useMemo(() => ({ glow: make(), core: make() }), []);
  useFrame((_, dt) => {
    const shot = game.shot;
    const curved = Boolean(shot && Math.abs(shot.curve) > 0.05);
    const flying = game.phase === "flight" && curved;
    if (flying) fade.current = 1;
    else fade.current = Math.max(0, fade.current - dt * 2.2);
    const visible = curved && fade.current > 0.01 && (game.phase === "flight" || game.phase === "result");
    glow.current!.visible = visible;
    core.current!.visible = visible;
    if (!visible || !shot) return;
    const stopAt = shot.outcome === "saved" ? 1 - 0.45 / SPOT_Z : 1;
    const head = game.phase === "flight" ? Math.min(stopAt, game.timer / shot.seconds) : stopAt;
    const tail = Math.max(0, head - 0.85);
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= CURL_TRAIL; i += 1) {
      const p = flightPoint(shot, tail + ((head - tail) * i) / CURL_TRAIL);
      pts.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    for (const [g, width] of [[geometry.glow, 0.2], [geometry.core, 0.06]] as const) {
      const pos = g.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i <= CURL_TRAIL; i += 1) {
        const prev = pts[Math.max(0, i - 1)]!;
        const next = pts[Math.min(CURL_TRAIL, i + 1)]!;
        const dir = new THREE.Vector3().subVectors(next, prev);
        const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
        const w = width * (0.15 + 0.85 * (i / CURL_TRAIL));
        const a = pts[i]!.clone().addScaledVector(side, w);
        const b = pts[i]!.clone().addScaledVector(side, -w);
        pos.setXYZ(i * 2, a.x, a.y, a.z);
        pos.setXYZ(i * 2 + 1, b.x, b.y, b.z);
      }
      pos.needsUpdate = true;
    }
    (glow.current!.material as THREE.MeshBasicMaterial).opacity = 0.32 * fade.current;
    (core.current!.material as THREE.MeshBasicMaterial).opacity = 0.9 * fade.current;
  });
  return (
    <group>
      <mesh ref={glow} geometry={geometry.glow} frustumCulled={false} visible={false} renderOrder={3}>
        <meshBasicMaterial color="#39c6ff" transparent opacity={0.3} depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} toneMapped={false} />
      </mesh>
      <mesh ref={core} geometry={geometry.core} frustumCulled={false} visible={false} renderOrder={3}>
        <meshBasicMaterial color="#c8f7ff" transparent opacity={0.9} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
    </group>
  );
}

const CONFETTI = 260;

function Confetti({ game }: { game: Game }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const pieces = useMemo(() => {
    const random = seeded(31);
    return Array.from({ length: CONFETTI }, () => ({
      x: (random() - 0.5) * 14, y: 3 + random() * 4.5, z: -3 + random() * 6,
      fall: 0.9 + random() * 1.3, spin: 3 + random() * 7, phase: random() * 6.3,
    }));
  }, []);
  const temp = useMemo(() => new THREE.Object3D(), []);
  useLayoutEffect(() => {
    const colors = ["#ffc93c", "#ff4d5e", "#35e08a", "#ffffff", "#49b6ff"];
    const color = new THREE.Color();
    pieces.forEach((_, i) => mesh.current!.setColorAt(i, color.set(colors[i % colors.length]!)));
    mesh.current!.instanceColor!.needsUpdate = true;
  }, [pieces]);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    m.visible = game.phase === "result" && game.last?.outcome === "goal";
    if (!m.visible) return;
    const t = game.timer;
    pieces.forEach((p, i) => {
      temp.position.set(p.x + Math.sin(t * 3 + p.phase) * 0.3, p.y - p.fall * t * 1.4, p.z);
      temp.rotation.set(t * p.spin, p.phase, t * p.spin * 0.6);
      temp.updateMatrix();
      m.setMatrixAt(i, temp.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, CONFETTI]} frustumCulled={false} visible={false}>
      <planeGeometry args={[0.11, 0.07]} />
      <meshBasicMaterial side={THREE.DoubleSide} toneMapped={false} />
    </instancedMesh>
  );
}

// ---------- scene ----------

export function PenaltyWorld({ game, input, paused, onEvents, onFrame }: Props) {
  const keeper = useRef<Rig>(null);
  const striker = useRef<Rig>(null);
  const keeperShadow = useRef<THREE.Mesh>(null);
  const strikerShadow = useRef<THREE.Mesh>(null);
  const { camera, size } = useThree();
  const aimRay = useMemo(() => ({ ray: new THREE.Raycaster(), plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), point: new THREE.Vector3(), ndc: new THREE.Vector2() }), []);
  const spot = useMemo(() => new THREE.Vector3(), []);
  const push = useRef(0);
  useStadiumEnvironment();

  // Runs before the other animations so everything draws the same moment.
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.1);
    if (input.pointer) {
      aimRay.ndc.set(input.pointer.x, input.pointer.y);
      aimRay.ray.setFromCamera(aimRay.ndc, camera);
      if (aimRay.ray.ray.intersectPlane(aimRay.plane, aimRay.point)) input.target = { x: aimRay.point.x, y: aimRay.point.y };
      input.pointer = null;
    }
    // Turn a freshly drawn stroke into a target on the goal plane and a curl.
    const drawn = game.draw.path;
    if (game.draw.mode === "locked" && drawn && !drawn.ready && drawn.points.length > 1) {
      const project = (p: { x: number; y: number }) => {
        aimRay.ndc.set((p.x / Math.max(1, size.width)) * 2 - 1, 1 - (p.y / Math.max(1, size.height)) * 2);
        aimRay.ray.setFromCamera(aimRay.ndc, camera);
        return aimRay.ray.ray.intersectPlane(aimRay.plane, aimRay.point) ? { x: aimRay.point.x, y: aimRay.point.y } : null;
      };
      const end = drawn.points[drawn.points.length - 1]!;
      const target = project(end);
      if (target) {
        // Curl: how far the drawn curve bows sideways from the straight line between the ball and
        // where the stroke ends, measured on screen at mid-flight and scaled to metres.
        const ballAt = spot.set(0, BALL_RADIUS, SPOT_Z).project(camera);
        const ballScreen = { x: ((ballAt.x + 1) / 2) * size.width, y: ((1 - ballAt.y) / 2) * size.height };
        const mid = drawn.points[Math.floor(drawn.points.length / 2)]!;
        const cx = end.x - ballScreen.x;
        const cy = end.y - ballScreen.y;
        const chord = Math.hypot(cx, cy) || 1;
        const side = (cx * (mid.y - ballScreen.y) - cy * (mid.x - ballScreen.x)) / chord;
        // Screen pixels to metres at the goal plane.
        const left = spot.set(-GOAL_HALF, 1, 0).project(camera).x;
        const right = spot.set(GOAL_HALF, 1, 0).project(camera).x;
        const pxPerMetre = (Math.abs(right - left) / 2) * size.width / (2 * GOAL_HALF) || 60;
        let curve = (side / pxPerMetre) * 2;
        if (Math.abs(curve) < 0.18) curve = 0;
        curve = THREE.MathUtils.clamp(curve, -2.6, 2.6);
        drawn.target = { x: THREE.MathUtils.clamp(target.x, -4.1, 4.1), y: THREE.MathUtils.clamp(target.y, 0.2, 2.75) };
        drawn.curve = curve;
        drawn.label = curve > 0 ? "Right curl" : curve < 0 ? "Left curl" : "Straight";
        drawn.ready = true;
        game.aim = { ...drawn.target };
      }
    }
    if (!paused) {
      const events = step(game, input, dt);
      if (events.length > 0) onEvents(events);
    }
    onFrame();

    // Frame the goal whatever the stage shape, then lean in while the ball flies.
    const view = camera as THREE.PerspectiveCamera;
    const aspect = size.width / Math.max(1, size.height);
    const wanted = game.phase === "flight" || game.phase === "result" ? 1 : 0;
    push.current = THREE.MathUtils.damp(push.current, wanted, 3, dt);
    const half = THREE.MathUtils.degToRad(15);
    const fit = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) * Math.max(1, 1.32 / aspect)));
    view.fov = fit - push.current * 2.4;
    const shake = game.phase === "result" && game.last && game.last.outcome !== "wide" ? Math.exp(-game.timer * 7) * Math.sin(game.timer * 60) * 0.06 : 0;
    view.position.set(shake, 3.15 - push.current * 0.25, 20.3 - push.current * 1.5);
    view.lookAt(game.ball.x * 0.08 * push.current, 1.2, 4);
    view.updateProjectionMatrix();
  }, -1);

  useFrame(() => {
    if (!keeper.current || !striker.current) return;
    animateKeeper(keeper.current, game);
    animateStriker(striker.current, game);
    const ghost = game.phase === "flight" || game.phase === "result" ? 0.28 : 1;
    striker.current.root.traverse((node) => {
      const material = (node as THREE.Mesh).material as THREE.Material | undefined;
      if (!material) return;
      material.transparent = material.opacity < 0.99 || ghost < 1;
      material.opacity = THREE.MathUtils.lerp(material.opacity, ghost, 0.3);
    });
    keeperShadow.current!.position.set(keeper.current.root.position.x, 0.015, 0.45);
    strikerShadow.current!.position.set(striker.current.root.position.x, 0.015, striker.current.root.position.z);
  });

  const blob = (ref: typeof keeperShadow) => (
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]} scale={[1.4, 0.8, 1]}>
      <circleGeometry args={[0.42, 24]} />
      <meshBasicMaterial color="#000000" transparent opacity={0.35} depthWrite={false} />
    </mesh>
  );

  return (
    <>
      <color attach="background" args={["#020912"]} />
      <hemisphereLight args={["#cfe8ff", "#14431f", 0.85]} />
      {/* Key floodlight from the near-left tower, warm and strong. */}
      <directionalLight position={[-9, 16, 12]} intensity={2.6} color="#fff4e0" />
      {/* Cool rim light from the far towers, carving the players and goal out of the night. */}
      <directionalLight position={[10, 12, -12]} intensity={2.2} color="#8fd4ff" />
      <directionalLight position={[-12, 10, -10]} intensity={1.1} color="#bcd8ff" />
      <spotLight position={[0, 18, 16]} angle={0.55} penumbra={0.8} intensity={90} distance={60} decay={2} color="#fff8ec" />
      <Stadium game={game} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 6]}>
        <planeGeometry args={[80, 50]} />
        <shaderMaterial vertexShader={worldVertex} fragmentShader={pitchFragment} />
      </mesh>
      <Goal game={game} />
      {blob(keeperShadow)}
      {blob(strikerShadow)}
      <Player ref={keeper} kit={KEEPER_KIT} />
      <Player ref={striker} kit={STRIKER_KIT} />
      <CrownTarget game={game} />
      <Reticle game={game} />
      <DrawnPath game={game} />
      <Ball game={game} />
      <Confetti game={game} />
    </>
  );
}
