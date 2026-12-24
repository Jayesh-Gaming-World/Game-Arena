import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import sceneModel from "../assets/models/bullseye-scene.glb";
import dartModel from "../assets/models/bullseye-dart.glb";
import armModel from "../assets/models/bullseye-arm.glb";
import { loadCourtModel } from "./loadCourtModel";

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

function boardPoint(x: number, y: number, z = 0.012) {
  return new THREE.Vector3((x - CX) / R, -(y - CY) / R, z);
}

type Models = { scene: THREE.Group; dart: THREE.Group; arm: THREE.Group };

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
      onAimRef.current(CX + hit.x * R, CY - hit.y * R);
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
      const target = boardPoint(flight.x, flight.y);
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
          } else {
            dart.position.copy(target);
            dart.quaternion.setFromEuler(new THREE.Euler(0.22, -0.1, 0));
          }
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
    if (flight) {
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
      <color attach="background" args={["#1d1410"]} />
      <hemisphereLight args={["#ffe2c0", "#3a2618", 0.55]} />
      <ambientLight intensity={0.25} />
      <spotLight
        position={[0, 2.2, 1.2]}
        angle={0.9}
        penumbra={0.6}
        intensity={28}
        color="#ffd9a8"
        castShadow
        shadow-mapSize={[1024, 1024]}
      />
      <pointLight position={[1.2, 0.4, 6.6]} intensity={6} distance={9} color="#ffe0b8" />
      <directionalLight position={[-3, 2, 5]} intensity={0.6} color="#fff1dc" />

      <primitive object={models.scene} />

      {stuckDarts.map((dart, index) => {
        const d = stuck[index];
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
          <torusGeometry args={[0.075, 0.012, 10, 40]} />
          <meshBasicMaterial color="#1a120e" />
        </mesh>
        <mesh position={[0, 0, 0.004]}>
          <torusGeometry args={[0.075, 0.006, 10, 40]} />
          <meshBasicMaterial color="#ffe08a" />
        </mesh>
        <mesh position={[0, 0, 0.004]}>
          <boxGeometry args={[0.24, 0.012, 0.004]} />
          <meshBasicMaterial color="#ffe08a" />
        </mesh>
        <mesh position={[0, 0, 0.004]}>
          <boxGeometry args={[0.012, 0.24, 0.004]} />
          <meshBasicMaterial color="#ffe08a" />
        </mesh>
      </group>
    </>
  );
}
