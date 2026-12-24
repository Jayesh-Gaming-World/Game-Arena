import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import sceneModel from "../assets/models/bullseye-scene.glb";
import dartModel from "../assets/models/bullseye-dart.glb";
import armModel from "../assets/models/bullseye-arm.glb";
import { loadCourtModel } from "./loadCourtModel";
import { ArenaEnvironment, BoardSpotlights } from "./ArenaLights";

export type BoardDart = { x: number; y: number };

// The SVG board this game scores against: centre (300, 280), scoring radius 220.
const CX = 300;
const CY = 280;
const R = 220;

// Throw timeline, in seconds.
const WINDUP = 0.12;
const RELEASE = 0.3;
const LAND = 0.72;
const DROP_END = 0.8;
const RETURN_END = 1.1;
const ZOOM_END = 1.35;
const HOLD_END = 2.15;
const CAMERA_BACK = 2.7;
const HOME_CAM = new THREE.Vector3(0.15, 0.25, 8.9);
const HOME_LOOK = new THREE.Vector3(0, -0.1, 0);

// Where the barrel sits along the dart model (tip at the origin, flights toward +Z).
const GRIP = 0.37;

// Overhand: the hand is raised beside the head and throws forward from above.
const ARM_READY = new THREE.Vector3(0.95, 0.55, 6.95);
const ARM_BACK = new THREE.Vector3(1.05, 0.85, 7.35);
const ARM_RELEASE = new THREE.Vector3(0.72, 0.62, 6.25);
const ARM_FOLLOW = new THREE.Vector3(0.55, 0.35, 5.95);
const ARM_HIDDEN = new THREE.Vector3(1.15, -3.4, 7.2);
const ARM_ROLL = THREE.MathUtils.degToRad(-20);

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// A dart that lands outside the dartboard (scoring radius 1, outer rim 1.135) is a miss:
// it strikes the cabinet or wall behind it, bounces off and drops to the floor.
const BOARD_EDGE = 1.135;
const FLOOR_Y = -3.2;
const DART_RADIUS = 0.066;
const REST_Y = FLOOR_Y + DART_RADIUS;
const MISS_ZOOM_END = 1.0;
const MISS_WIDE_END = 1.5;
// Bullseye fin separation and petal fall run slowly; the camera stays zoomed on the fins while they come off.
const BULL_ZOOM_END = 1.1;
const BULL_HOLD_END = 3.6;
const BULL_WIDE_END = 4.4;
const BULL_PETAL_END = 7.4;
const BULL_CAMERA_BACK = 8.0;
export const BULL_THROW_MS = 8000;
const WALL_VIEW = new THREE.Vector3(0.3, -0.35, 6.6);

function isMiss(d: BoardDart) {
  return Math.hypot((d.x - CX) / R, (d.y - CY) / R) > BOARD_EDGE;
}

// Front surface, in game units, at a point on the board plane: the cabinet panel or frame, else the back wall.
function surroundZ(x: number, y: number) {
  const S = BOARD_SCALE;
  const inCabinet = Math.abs(x) <= 1.65 * S && y >= -1.825 * S && y <= 1.725 * S;
  if (!inCabinet) return -0.25;
  const onFrame = Math.abs(x) >= 1.53 * S || y >= 1.6 * S || y <= -1.71 * S;
  return onFrame ? -0.06 : -0.145;
}

function impactPoint(d: BoardDart) {
  const p = boardPoint(d.x, d.y);
  p.z = surroundZ(p.x, p.y) + 0.004;
  return p;
}

// Where a missed dart comes to rest: on the floor below where it struck, a little out from the wall.
function floorRest(impact: THREE.Vector3) {
  const side = impact.x >= 0 ? 1 : -1;
  return new THREE.Vector3(
    THREE.MathUtils.clamp(impact.x + side * 0.08, -4, 4),
    REST_Y,
    impact.z + 0.62,
  );
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const INTO_WALL = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.22, -0.1, 0));

// Pose of a missed dart `tau` seconds after it strikes the wall.
function missPose(tau: number, impact: THREE.Vector3) {
  const rest = floorRest(impact);
  const side = impact.x >= 0 ? 1 : -1;
  const lie = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, side * (1.15));
  const position = new THREE.Vector3();
  const quaternion = INTO_WALL.clone();
  const bounce = new THREE.Vector3(impact.x + side * 0.03, impact.y - 0.03, impact.z + 0.36);
  if (tau < 0.2) {
    // rebound off the wall, lifting slightly
    const k = clamp01(tau / 0.2);
    position.lerpVectors(impact, bounce, easeOut(k));
    position.y += Math.sin(k * Math.PI) * 0.05;
    quaternion.slerp(lie, 0.12 * k);
  } else {
    const fallTime = Math.min(0.8, Math.max(0.4, Math.sqrt((2 * Math.max(0.05, bounce.y - REST_Y)) / 9.5)));
    const f = tau - 0.2;
    if (f < fallTime) {
      // gravity takes over: drops to the floor, drifting out from the wall, tumbling as it goes
      const k = f / fallTime;
      position.set(lerp(bounce.x, rest.x, k), bounce.y - (bounce.y - REST_Y) * k * k, lerp(bounce.z, rest.z, easeOut(k)));
      quaternion.slerp(lie, 0.12 + 0.88 * easeInOut(k));
      quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.sin(k * Math.PI) * side * 0.9));
    } else {
      const h = f - fallTime;
      position.copy(rest);
      quaternion.copy(lie);
      // small hop off the floor, then a tiny second one, then it lies still
      if (h < 0.26) position.y += Math.sin((h / 0.26) * Math.PI) * 0.16;
      else if (h < 0.4) position.y += Math.sin(((h - 0.26) / 0.14) * Math.PI) * 0.045;
      const tilt = h < 0.26 ? Math.sin((h / 0.26) * Math.PI) * 0.25 : 0;
      quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt));
    }
  }
  return { position, quaternion };
}

// The dartboard and its cabinet are enlarged so the board is easier to see from the oche.
// Board coordinates stay the same; only their placement in the room is scaled.
const BOARD_SCALE = 1.6;

function boardPoint(x: number, y: number, z = 0.012) {
  return new THREE.Vector3(((x - CX) / R) * BOARD_SCALE, (-(y - CY) / R) * BOARD_SCALE, z);
}

// Enlarge the dartboard, its number ring and the cabinet around it, and move the lamp, chalkboard
// and shelf out of the way. Only x and y change, so every surface keeps its depth.
function enlargeBoard(scene: THREE.Group) {
  if (scene.userData.enlarged) return;
  scene.userData.enlarged = true;
  const S = BOARD_SCALE;
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const name = materials[0]?.name ?? "";
    const position = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < position.count; i += 1) {
      let x = position.getX(i);
      let y = position.getY(i);
      const z = position.getZ(i);
      if (name === "BoardSide" || name === "BoardFace" || name === "Wire") {
        x *= S;
        y *= S;
      } else if (name === "Numbers" && z > -0.05) {
        // numbers around the board (the sign text on the right sits farther back)
        x *= S;
        y *= S;
      } else if (
        (name === "Wood" || name === "DarkWood") &&
        Math.abs(x) <= 1.67 &&
        y >= -1.85 &&
        y <= 1.75 &&
        z >= -0.185
      ) {
        // cabinet back, panel and frame (not the wall rails, panelling or shelves)
        x *= S;
        y *= S;
      } else if (name === "Black" || name === "LampShade" || name === "Bulb") {
        // The old hanging bulb is replaced by the two spotlights.
        mesh.visible = false;
      } else if (name === "Chalkboard" || name === "ChalkText") {
        x -= 0.6;
      } else if (
        name === "Mug" ||
        name === "Bottle" ||
        name === "SignFace" ||
        (name === "Numbers" && z <= -0.05) ||
        ((name === "Wood" || name === "DarkWood") && x >= 2.0)
      ) {
        x += 0.75;
      }
      position.setXYZ(i, x, y, z);
    }
    position.needsUpdate = true;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  });
}

type Models = { scene: THREE.Group; dart: THREE.Group; arm: THREE.Group };

// Replaces the modelled 501 / 301 / Cricket lettering on the green board with our own message.
function ChalkMessage({ scene }: { scene: THREE.Group }) {
  const board = useMemo(() => {
    const box = new THREE.Box3();
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const name = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name;
      if (name === "ChalkText") mesh.visible = false;
      if (name === "Chalkboard") {
        mesh.updateWorldMatrix(true, false);
        box.expandByObject(mesh);
      }
    });
    if (box.isEmpty() || typeof document === "undefined") return null;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = Math.round((512 * size.y) / size.x);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chalk = '"Chalkboard SE", "Comic Sans MS", "Segoe Print", cursive';
      const lines: [string, number, string][] = [
        ["Strive", 112, "#fdf6e3"],
        ["for the", 74, "#dfe9df"],
        ["highest", 104, "#ffe08a"],
        ["score", 112, "#ffe08a"],
      ];
      const total = lines.reduce((sum, line) => sum + line[1] * 1.12, 0);
      let y = (canvas.height - total) / 2;
      for (const [text, fontSize, color] of lines) {
        ctx.font = `700 ${fontSize}px ${chalk}`;
        ctx.fillStyle = color;
        ctx.fillText(text, 256, y + fontSize * 0.56, 470);
        y += fontSize * 1.12;
      }
      ctx.strokeStyle = "rgba(253, 246, 227, 0.75)";
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(120, y + 14);
      ctx.quadraticCurveTo(256, y + 34, 392, y + 8);
      ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return { texture, position: [center.x, center.y, box.max.z + 0.012] as [number, number, number], width: size.x * 0.94, height: size.y * 0.94 };
  }, [scene]);

  if (!board) return null;
  return (
    <mesh position={board.position}>
      <planeGeometry args={[board.width, board.height]} />
      <meshBasicMaterial map={board.texture} transparent />
    </mesh>
  );
}

// Bullseye (the inner 50, radius 0.045): on impact the four fins break off and drift away
// like the stages of a rocket separating after launch.
const BULL_R = 0.045;
function isBullseye(d: BoardDart) {
  return Math.hypot((d.x - CX) / R, (d.y - CY) / R) <= BULL_R;
}

// Split a fin mesh (two opposite fins sharing a material) into its connected pieces.
function splitPieces(mesh: THREE.Mesh): THREE.BufferGeometry[] {
  const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  const pos = geo.getAttribute("position");
  const triCount = pos.count / 3;
  const parent = Array.from({ length: triCount }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const seen = new Map<string, number>();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
      const other = seen.get(key);
      if (other === undefined) seen.set(key, t);
      else parent[find(t)] = find(other);
    }
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const r = find(t);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(t);
  }
  const pieces: THREE.BufferGeometry[] = [];
  for (const tris of groups.values()) {
    const piece = new THREE.BufferGeometry();
    for (const name of Object.keys(geo.attributes)) {
      const attr = geo.getAttribute(name) as THREE.BufferAttribute;
      const size = attr.itemSize;
      const arr = new Float32Array(tris.length * 3 * size);
      tris.forEach((t, j) => {
        for (let k = 0; k < 3; k++) {
          for (let c = 0; c < size; c++) arr[(j * 3 + k) * size + c] = attr.getComponent(t * 3 + k, c);
        }
      });
      piece.setAttribute(name, new THREE.BufferAttribute(arr, size));
    }
    piece.computeBoundingSphere();
    pieces.push(piece);
  }
  return pieces;
}

const finPieces = new WeakMap<THREE.Group, THREE.Object3D[]>();

// Replace the dart's fin meshes with one pivot per fin, so each fin can fly off on its own.
function prepareFins(dart: THREE.Group) {
  if (finPieces.has(dart)) return;
  dart.updateMatrixWorld(true);
  const finMeshes: THREE.Mesh[] = [];
  dart.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.some((m) => m && m.name.startsWith("Flight"))) finMeshes.push(mesh);
  });
  const pivots: THREE.Object3D[] = [];
  for (const mesh of finMeshes) {
    const parent = mesh.parent!;
    for (const piece of splitPieces(mesh)) {
      piece.computeBoundingBox();
      const centre = piece.boundingBox!.getCenter(new THREE.Vector3());
      piece.translate(-centre.x, -centre.y, -centre.z);
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material).clone();
      material.transparent = true;
      const fin = new THREE.Mesh(piece, material);
      fin.castShadow = true;
      const pivot = new THREE.Group();
      pivot.position.copy(centre);
      pivot.add(fin);
      pivot.userData.dir = new THREE.Vector3(centre.x, centre.y, 0).normalize();
      parent.add(pivot);
      pivots.push(pivot);
    }
    parent.remove(mesh);
  }
  finPieces.set(dart, pivots);
}

// Put the fins back on (attached), or pose them `tau` seconds after a bullseye impact:
// they pop off and spread apart like rocket stages separating, then flutter down to the
// floor like falling flower petals.
const FIN_POP_END = 1.8;

function poseFins(dart: THREE.Group, tau: number | null) {
  prepareFins(dart);
  const pivots = finPieces.get(dart)!;
  dart.updateWorldMatrix(true, true);
  pivots.forEach((pivot, i) => {
    const fin = pivot.children[0] as THREE.Mesh;
    const mat = fin.material as THREE.MeshStandardMaterial;
    const parent = pivot.parent!;
    if (!pivot.userData.home) pivot.userData.home = pivot.position.clone();
    const base = pivot.userData.home as THREE.Vector3;
    pivot.visible = true;
    mat.opacity = 1;
    if (tau === null || tau < 0) {
      pivot.position.copy(base);
      pivot.rotation.set(0, 0, 0);
      pivot.quaternion.identity();
      return;
    }
    // where this fin was attached, in world space
    parent.updateWorldMatrix(true, false);
    const home = parent.localToWorld(base.clone());
    const homeQ = parent.getWorldQuaternion(new THREE.Quaternion());
    const angle = (i / pivots.length) * Math.PI * 2 + 0.6;
    const out = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0).applyQuaternion(homeQ);
    // stage separation: pop backwards off the dart and spread outwards
    const kp = clamp01(tau / FIN_POP_END);
    const ep = easeOut(kp);
    const popped = home.clone().addScaledVector(out, 0.22 * ep);
    popped.z += 0.38 * ep;
    popped.y += 0.06 * Math.sin(kp * Math.PI);
    const world = popped.clone();
    let worldQ = homeQ.clone();
    const spinAxis = new THREE.Vector3(0, 0, 1);
    if (tau > FIN_POP_END) {
      // petal fall: drift down slowly, swaying side to side and turning over
      const f = tau - FIN_POP_END;
      const floorY = FLOOR_Y + 0.012;
      const fallDur = 4.2;
      const k = clamp01(f / fallDur);
      const sway = Math.sin(f * 1.7 + i * 1.9);
      const sway2 = Math.cos(f * 1.3 + i * 2.6);
      world.y = lerp(popped.y, floorY, k * k * 0.35 + k * 0.65);
      world.x = popped.x + out.x * 0.25 * k + sway * 0.16 * Math.sin(k * Math.PI) + (i - 1.5) * 0.06 * k;
      world.z = popped.z + 0.25 * k + sway2 * 0.08 * Math.sin(k * Math.PI);
      const flat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(-Math.PI / 2 + sway * 0.35 * (1 - k), sway2 * 0.5 * (1 - k), angle + f * 0.45 * (1 - k * 0.6)),
      );
      worldQ = flat;
      if (k >= 1) {
        world.y = floorY;
        worldQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, angle));
      }
    } else {
      worldQ.multiply(new THREE.Quaternion().setFromAxisAngle(spinAxis, (i % 2 ? 1 : -1) * 0.6 * ep));
    }
    pivot.position.copy(parent.worldToLocal(world.clone()));
    const parentQ = parent.getWorldQuaternion(new THREE.Quaternion());
    pivot.quaternion.copy(parentQ.invert().multiply(worldQ));
  });
}

function cloneDart(source: THREE.Group) {
  const copy = source.clone(true);
  copy.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = true;
    }
  });
  return copy;
}

export function BullseyeWorld({
  aim,
  stuck,
  flight,
  flightStart,
  done,
  onAim,
  onThrow,
}: {
  aim: BoardDart;
  stuck: BoardDart[];
  flight: BoardDart | null;
  flightStart: number;
  done: boolean;
  onAim: (x: number, y: number) => void;
  onThrow: () => void;
}) {
  const [models, setModels] = useState<Models | null>(null);
  const { camera, size, gl } = useThree();
  const onAimRef = useRef(onAim);
  const onThrowRef = useRef(onThrow);
  onAimRef.current = onAim;
  onThrowRef.current = onThrow;

  useEffect(() => {
    const canvas = gl.domElement as HTMLCanvasElement | undefined;
    if (!canvas || typeof canvas.addEventListener !== "function") return;
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const hit = new THREE.Vector3();
    const ndc = new THREE.Vector2();
    const aimFrom = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      ndc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      onAimRef.current(CX + (hit.x / BOARD_SCALE) * R, CY - (hit.y / BOARD_SCALE) * R);
    };
    const onMove = (event: PointerEvent) => aimFrom(event);
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      aimFrom(event);
      onThrowRef.current();
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerdown", onDown);
    return () => {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerdown", onDown);
    };
  }, [camera, gl]);

  useEffect(() => {
    let alive = true;
    Promise.all([loadCourtModel(sceneModel), loadCourtModel(dartModel), loadCourtModel(armModel)]).then(
      ([scene, dart, arm]) => {
        enlargeBoard(scene);
        if (alive) setModels({ scene, dart, arm });
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  // First-person camera: standing at the oche, looking straight at the board.
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.position.set(0.15, 0.25, 8.9);
    cam.lookAt(0, -0.1, 0);
    const aspect = size.width / Math.max(1, size.height);
    cam.fov = aspect < 1 ? 62 : 50;
    cam.near = 0.05;
    cam.far = 60;
    cam.updateProjectionMatrix();
  }, [camera, size]);

  const armGroup = useRef<THREE.Group>(null);
  const heldDart = useRef<THREE.Group>(null);
  const flyingDart = useRef<THREE.Group>(null);
  const aimRing = useRef<THREE.Group>(null);
  const laser = useRef<THREE.Mesh>(null);
  const camPos = useRef(HOME_CAM.clone());
  const camLook = useRef(HOME_LOOK.clone());

  const held = useMemo(() => (models ? cloneDart(models.dart) : null), [models]);
  const flying = useMemo(() => (models ? cloneDart(models.dart) : null), [models]);
  const stuckDarts = useMemo(
    () => (models ? stuck.map(() => cloneDart(models.dart)) : []),
    [models, stuck],
  );

  useFrame(() => {
    const arm = armGroup.current;
    if (!arm) return;
    const now = performance.now();
    const t = flight ? (now - flightStart) / 1000 : -1;
    const pos = ARM_READY.clone();
    let roll = ARM_ROLL;
    let holding = !done;
    let showFlight = false;

    if (flight) {
      const missed = isMiss(flight);
      const target = missed ? impactPoint(flight) : boardPoint(flight.x, flight.y);
      if (t < WINDUP) {
        pos.lerpVectors(ARM_READY, ARM_BACK, easeInOut(clamp01(t / WINDUP)));
      } else if (t < RELEASE) {
        pos.lerpVectors(ARM_BACK, ARM_RELEASE, easeOut(clamp01((t - WINDUP) / (RELEASE - WINDUP))));
      } else if (t < DROP_END) {
        const k = clamp01((t - RELEASE) / (DROP_END - RELEASE));
        const mid = ARM_FOLLOW.clone();
        pos.lerpVectors(mid, ARM_HIDDEN, easeInOut(k));
        if (k < 0.25) pos.lerpVectors(ARM_RELEASE, ARM_FOLLOW, k / 0.25);
        roll += k * 0.5;
      } else if (t < RETURN_END && !done) {
        pos.lerpVectors(ARM_HIDDEN, ARM_READY, easeOut(clamp01((t - DROP_END) / (RETURN_END - DROP_END))));
      } else {
        pos.copy(done ? ARM_HIDDEN : ARM_READY);
      }
      holding = t < RELEASE && !done ? true : t >= RETURN_END && !done;
      if (t >= RELEASE) {
        showFlight = true;
        const dart = flyingDart.current;
        if (dart) {
          if (t < LAND) {
            const k = clamp01((t - RELEASE) / (LAND - RELEASE));
            const start = ARM_RELEASE.clone().add(new THREE.Vector3(0, 0, -GRIP));
            const p = start.clone().lerp(target, k);
            p.y += Math.sin(k * Math.PI) * 0.12;
            dart.position.copy(p);
            const dir = target.clone().sub(start).normalize();
            dart.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir);
            // settle nose-down into the board near the end
            if (k > 0.7) {
              const s = (k - 0.7) / 0.3;
              const end = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.22, -0.1, 0));
              dart.quaternion.slerp(end, s);
            }
          } else if (missed) {
            const pose = missPose(t - LAND, target);
            dart.position.copy(pose.position);
            dart.quaternion.copy(pose.quaternion);
          } else {
            dart.position.copy(target);
            dart.quaternion.setFromEuler(new THREE.Euler(0.22, -0.1, 0));
          }
          poseFins(dart, isBullseye(flight) && t >= LAND ? t - LAND : null);
        }
      }
    } else if (done) {
      pos.copy(ARM_HIDDEN);
      holding = false;
    } else {
      // gentle sway while aiming
      pos.x += (aim.x - CX) / R * 0.08;
      pos.y += -(aim.y - CY) / R * 0.06;
    }

    const cam = camera as THREE.PerspectiveCamera;
    const home = HOME_CAM.clone();
    const homeLook = HOME_LOOK.clone();
    if (flight && isMiss(flight)) {
      // Miss: follow the dart in, zoom on where it strikes the wall, then pull back so the fall to the floor is visible.
      const target = impactPoint(flight);
      const start = ARM_RELEASE.clone().add(new THREE.Vector3(0, 0, -GRIP));
      const flightK = clamp01((t - RELEASE) / (LAND - RELEASE));
      const dartPos = start.clone().lerp(target, flightK);
      dartPos.y += Math.sin(flightK * Math.PI) * 0.12;
      const dir = target.clone().sub(start).normalize();
      const pov = dartPos.clone().addScaledVector(dir, -0.55).add(new THREE.Vector3(0.08, 0.12, 0));
      const zoom = target.clone().add(new THREE.Vector3(target.x >= 0 ? -1.1 : 1.1, 0.45, 2.6));
      const wide = WALL_VIEW.clone();
      wide.x += target.x * 0.3;
      const falling = t >= LAND ? missPose(t - LAND, target).position : target.clone();
      const wideLook = new THREE.Vector3(target.x * 0.6, lerp(target.y, falling.y, 0.7) - 0.25, 0);
      if (t < RELEASE) {
        camPos.current.copy(home);
        camLook.current.copy(homeLook);
      } else if (t < LAND) {
        const k = easeInOut(clamp01((t - RELEASE) / 0.18));
        camPos.current.lerpVectors(home, pov, k);
        camLook.current.lerpVectors(homeLook, target, k);
      } else if (t < MISS_ZOOM_END) {
        const k = easeInOut(clamp01((t - LAND) / (MISS_ZOOM_END - LAND)));
        camPos.current.lerpVectors(pov, zoom, k);
        camLook.current.copy(target);
      } else if (t < MISS_WIDE_END) {
        const k = easeInOut(clamp01((t - MISS_ZOOM_END) / (MISS_WIDE_END - MISS_ZOOM_END)));
        camPos.current.lerpVectors(zoom, wide, k);
        camLook.current.lerpVectors(target, wideLook, k);
      } else if (t < HOLD_END) {
        camPos.current.copy(wide);
        camLook.current.copy(wideLook);
      } else {
        const k = easeInOut(clamp01((t - HOLD_END) / (CAMERA_BACK - HOLD_END)));
        camPos.current.lerpVectors(wide, home, k);
        camLook.current.lerpVectors(wideLook, homeLook, k);
      }
    } else if (flight && isBullseye(flight)) {
      // Bullseye: follow the dart in, zoom in close on the fins as they separate, then pull back and
      // down so the fins fluttering to the floor like petals stays in view.
      const target = boardPoint(flight.x, flight.y);
      const start = ARM_RELEASE.clone().add(new THREE.Vector3(0, 0, -GRIP));
      const flightK = clamp01((t - RELEASE) / (LAND - RELEASE));
      const dartPos = start.clone().lerp(target, flightK);
      dartPos.y += Math.sin(flightK * Math.PI) * 0.12;
      const dir = target.clone().sub(start).normalize();
      const pov = dartPos.clone().addScaledVector(dir, -0.55).add(new THREE.Vector3(0.08, 0.12, 0));
      const finSpot = target.clone().add(new THREE.Vector3(0, 0, 0.85));
      const finCam = finSpot.clone().add(new THREE.Vector3(0.55, 0.3, 1.05));
      const petalCam = new THREE.Vector3(1.3, -0.9, 4.6);
      const petalLook = new THREE.Vector3(0.05, -1.7, 0.5);
      if (t < RELEASE) {
        camPos.current.copy(home);
        camLook.current.copy(homeLook);
      } else if (t < LAND) {
        const k = easeInOut(clamp01((t - RELEASE) / 0.18));
        camPos.current.lerpVectors(home, pov, k);
        camLook.current.lerpVectors(homeLook, target, k);
      } else if (t < BULL_ZOOM_END) {
        const k = easeInOut(clamp01((t - LAND) / (BULL_ZOOM_END - LAND)));
        camPos.current.lerpVectors(pov, finCam, k);
        camLook.current.lerpVectors(target, finSpot, k);
      } else if (t < BULL_HOLD_END) {
        camPos.current.copy(finCam);
        camLook.current.copy(finSpot);
      } else if (t < BULL_WIDE_END) {
        const k = easeInOut(clamp01((t - BULL_HOLD_END) / (BULL_WIDE_END - BULL_HOLD_END)));
        camPos.current.lerpVectors(finCam, petalCam, k);
        camLook.current.lerpVectors(finSpot, petalLook, k);
      } else if (t < BULL_PETAL_END) {
        camPos.current.copy(petalCam);
        camLook.current.copy(petalLook);
      } else {
        const k = easeInOut(clamp01((t - BULL_PETAL_END) / (BULL_CAMERA_BACK - BULL_PETAL_END)));
        camPos.current.lerpVectors(petalCam, home, k);
        camLook.current.lerpVectors(petalLook, homeLook, k);
      }
    } else if (flight) {
      const target = boardPoint(flight.x, flight.y);
      const start = ARM_RELEASE.clone().add(new THREE.Vector3(0, 0, -GRIP));
      const flightK = clamp01((t - RELEASE) / (LAND - RELEASE));
      const dartPos = start.clone().lerp(target, flightK);
      dartPos.y += Math.sin(flightK * Math.PI) * 0.12;
      const dir = target.clone().sub(start).normalize();
      const pov = dartPos.clone().addScaledVector(dir, -0.55).add(new THREE.Vector3(0.08, 0.12, 0));
      const zoom = target.clone().add(new THREE.Vector3(0.18, 0.12, 0.85));
      if (t < RELEASE) {
        camPos.current.copy(home);
        camLook.current.copy(homeLook);
      } else if (t < LAND) {
        const k = easeInOut(clamp01((t - RELEASE) / 0.18));
        camPos.current.lerpVectors(home, pov, k);
        camLook.current.lerpVectors(homeLook, target, k);
      } else if (t < ZOOM_END) {
        const k = easeInOut(clamp01((t - LAND) / (ZOOM_END - LAND)));
        camPos.current.lerpVectors(pov, zoom, k);
        camLook.current.copy(target);
      } else if (t < HOLD_END) {
        camPos.current.copy(zoom);
        camLook.current.copy(target);
      } else {
        const k = easeInOut(clamp01((t - HOLD_END) / (CAMERA_BACK - HOLD_END)));
        camPos.current.lerpVectors(zoom, home, k);
        camLook.current.lerpVectors(target, homeLook, k);
      }
    } else {
      camPos.current.copy(home);
      camLook.current.copy(homeLook);
    }
    cam.position.copy(camPos.current);
    cam.lookAt(camLook.current);

    arm.position.copy(pos);
    arm.rotation.set(0, 0, roll);
    if (heldDart.current) heldDart.current.visible = holding;
    if (flyingDart.current) flyingDart.current.visible = showFlight;
    if (aimRing.current) {
      const p = boardPoint(aim.x, aim.y, 0.03);
      aimRing.current.position.copy(p);
      aimRing.current.visible = !done && !flight;
    }
    if (laser.current && heldDart.current) {
      arm.updateMatrixWorld(true);
      const from = heldDart.current.getWorldPosition(new THREE.Vector3());
      const to = boardPoint(aim.x, aim.y, 0.03);
      const span = to.clone().sub(from);
      const length = span.length();
      laser.current.visible = holding && !done && !flight && length > 0.001;
      laser.current.position.copy(from).addScaledVector(span, 0.5);
      laser.current.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), span.normalize());
      laser.current.scale.set(1, length, 1);
    }
  });

  if (!models) return null;

  return (
    <>
      <color attach="background" args={["#0b0f1a"]} />
      <ArenaEnvironment />
      <BoardSpotlights />
      <hemisphereLight args={["#ffe2c0", "#3a2618", 0.55]} />
      <ambientLight intensity={0.25} />
      <spotLight
        position={[0, 2.2, 1.2]}
        angle={0.9}
        penumbra={0.6}
        intensity={46}
        color="#ffd9a8"
        castShadow
        shadow-mapSize={[1024, 1024]}
      />
      <pointLight position={[1.2, 0.4, 6.6]} intensity={6} distance={9} color="#ffe0b8" />
      <directionalLight position={[-3, 2, 5]} intensity={0.6} color="#fff1dc" />

      <primitive object={models.scene} />
      <ChalkMessage scene={models.scene} />

      {stuckDarts.map((dart, index) => {
        const d = stuck[index];
        if (isMiss(d)) {
          const pose = missPose(10, impactPoint(d));
          return (
            <primitive
              key={`${index}-${d.x}-${d.y}`}
              object={dart}
              position={pose.position.toArray()}
              quaternion={pose.quaternion}
            />
          );
        }
        if (isBullseye(d)) poseFins(dart, 10);
        else poseFins(dart, null);
        const p = boardPoint(d.x, d.y);
        return (
          <primitive
            key={`${index}-${d.x}-${d.y}`}
            object={dart}
            position={[p.x, p.y, p.z]}
            rotation={[0.22, -0.1, (index % 3) * 0.4]}
          />
        );
      })}

      {flying ? <primitive ref={flyingDart} object={flying} visible={false} /> : null}

      <group ref={armGroup} position={ARM_READY.toArray()} rotation={[0, 0, ARM_ROLL]}>
        <primitive object={models.arm} />
        {held ? <primitive ref={heldDart} object={held} position={[0, 0, -GRIP]} /> : null}
      </group>

      <mesh ref={laser} visible={false}>
        <cylinderGeometry args={[0.008, 0.008, 1, 8, 1, true]} />
        <meshBasicMaterial color="#ff2a2a" transparent opacity={0.9} depthWrite={false} />
      </mesh>

      <group ref={aimRing}>
        <mesh>
          <torusGeometry args={[0.075 * BOARD_SCALE, 0.012 * BOARD_SCALE, 10, 40]} />
          <meshBasicMaterial color="#1a120e" />
        </mesh>
        <mesh position={[0, 0, 0.004]}>
          <torusGeometry args={[0.075 * BOARD_SCALE, 0.006 * BOARD_SCALE, 10, 40]} />
          <meshBasicMaterial color="#ffe08a" />
        </mesh>
        <mesh position={[0, 0, 0.004]}>
          <boxGeometry args={[0.24 * BOARD_SCALE, 0.012 * BOARD_SCALE, 0.004]} />
          <meshBasicMaterial color="#ffe08a" />
        </mesh>
        <mesh position={[0, 0, 0.004]}>
          <boxGeometry args={[0.012 * BOARD_SCALE, 0.24 * BOARD_SCALE, 0.004]} />
          <meshBasicMaterial color="#ffe08a" />
        </mesh>
      </group>
    </>
  );
}
