/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { ballTexture, woodTexture } from "./courtTextures";
import {
  BALL_RADIUS,
  flightPoint,
  HOOP_Y,
  readMeter,
  RIM_RADIUS,
  type PracticeState,
} from "./freeThrow";

const REST_BALL = { x: 0.34, y: 1.22, z: 0.62 };

export function CourtWorld({ practice }: { practice: PracticeState }) {
  return (
    <>
      <color attach="background" args={["#142033"]} />
      <fog attach="fog" args={["#142033", 22, 42]} />
      <CameraRig practice={practice} />
      <hemisphereLight args={["#d7e6ff", "#6a4328", 0.9]} />
      <directionalLight
        castShadow
        color="#fff1d6"
        intensity={1.4}
        position={[-4.5, 8, -2]}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={1}
        shadow-camera-far={24}
        shadow-camera-left={-8}
        shadow-camera-right={8}
        shadow-camera-top={8}
        shadow-camera-bottom={-8}
      />
      <directionalLight color="#9eb6d8" intensity={0.35} position={[5, 3, 4]} />
      <CourtFloor />
      <Shooter />
      <Hoop practice={practice} />
      <Ball practice={practice} />
      <AimLine practice={practice} />
      <ShotArc practice={practice} />
    </>
  );
}

function CameraRig({ practice }: { practice: PracticeState }) {
  const camera = useThree((state) => state.camera);
  const look = useRef(new THREE.Vector3(0, 1.85, 10.2));
  const target = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, delta) => {
    camera.position.set(0.15, 2.45, -3.85);
    target.set(practice.hoopX * 0.25, 1.7, practice.hoopZ - 1.4);
    look.current.lerp(target, 1 - Math.exp(-4 * delta));
    camera.lookAt(look.current);
  });
  return null;
}

function CourtFloor() {
  const wood = useMemo(() => woodTexture(), []);
  return (
    <group>
      <mesh position={[0, -0.08, 7.4]} receiveShadow>
        <boxGeometry args={[14.4, 0.16, 18.2]} />
        <meshStandardMaterial map={wood} roughness={0.72} metalness={0.04} />
      </mesh>
      <mesh position={[0, 0.02, 10.4]} receiveShadow>
        <boxGeometry args={[4.9, 0.03, 6]} />
        <meshStandardMaterial color="#b56d38" roughness={0.68} />
      </mesh>
      <mesh position={[0, 0.03, 0.1]}>
        <boxGeometry args={[3.6, 0.02, 0.08]} />
        <meshStandardMaterial color="#f3e2c8" roughness={0.55} />
      </mesh>
      <mesh position={[-2.45, 0.03, 10.4]}>
        <boxGeometry args={[0.08, 0.02, 6]} />
        <meshStandardMaterial color="#f3e2c8" roughness={0.55} />
      </mesh>
      <mesh position={[2.45, 0.03, 10.4]}>
        <boxGeometry args={[0.08, 0.02, 6]} />
        <meshStandardMaterial color="#f3e2c8" roughness={0.55} />
      </mesh>
      <mesh position={[0, 0.03, 13.4]}>
        <boxGeometry args={[4.98, 0.02, 0.08]} />
        <meshStandardMaterial color="#f3e2c8" roughness={0.55} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.025, 0.1]}>
        <ringGeometry args={[5.85, 6.05, 64, 1, Math.PI, Math.PI]} />
        <meshStandardMaterial color="#f3e2c8" roughness={0.5} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function Shooter() {
  return (
    <group position={[-0.72, 0, 0.55]}>
      <mesh position={[0, 0.55, 0]} castShadow>
        <cylinderGeometry args={[0.16, 0.2, 0.7, 20]} />
        <meshStandardMaterial color="#1f4e79" roughness={0.55} />
      </mesh>
      <mesh position={[0, 1.08, 0]} castShadow>
        <sphereGeometry args={[0.16, 24, 18]} />
        <meshStandardMaterial color="#f0c7a0" roughness={0.6} />
      </mesh>
    </group>
  );
}

function Hoop({ practice }: { practice: PracticeState }) {
  const group = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (!group.current) {
      return;
    }
    group.current.position.x = THREE.MathUtils.damp(group.current.position.x, practice.hoopX, 7, delta);
    group.current.position.z = THREE.MathUtils.damp(group.current.position.z, practice.hoopZ, 7, delta);
  });

  return (
    <group ref={group} position={[practice.hoopX, 0, practice.hoopZ]}>
      <mesh position={[0, 1.65, 0.85]} castShadow>
        <cylinderGeometry args={[0.07, 0.09, 3.3, 16]} />
        <meshStandardMaterial color="#8d99a6" metalness={0.45} roughness={0.35} />
      </mesh>
      <mesh position={[0, 3.4, 0.31]}>
        <boxGeometry args={[1.86, 1.16, 0.04]} />
        <meshStandardMaterial color="#c9c1b6" roughness={0.4} />
      </mesh>
      <mesh position={[0, 3.4, 0.35]} castShadow>
        <boxGeometry args={[1.8, 1.1, 0.08]} />
        <meshStandardMaterial color="#f7f3ec" roughness={0.32} metalness={0.04} emissive="#8d8478" emissiveIntensity={0.18} />
      </mesh>
      <mesh position={[0, 3.22, 0.4]}>
        <boxGeometry args={[0.59, 0.45, 0.02]} />
        <meshStandardMaterial color="#d94b2b" roughness={0.4} />
      </mesh>
      <mesh position={[0, HOOP_Y, 0]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <torusGeometry args={[RIM_RADIUS, 0.028, 14, 36]} />
        <meshStandardMaterial color="#e25822" metalness={0.55} roughness={0.28} />
      </mesh>
      <mesh position={[0, HOOP_Y - 0.22, 0]}>
        <cylinderGeometry args={[0.2, 0.12, 0.4, 16, 1, true]} />
        <meshStandardMaterial color="#f7f4ee" roughness={0.7} side={THREE.DoubleSide} transparent opacity={0.72} />
      </mesh>
      <pointLight color="#fff6e8" intensity={6} distance={8} position={[0, 3.5, -0.6]} />
    </group>
  );
}

function Ball({ practice }: { practice: PracticeState }) {
  const mesh = useRef<THREE.Mesh>(null);
  const map = useMemo(() => ballTexture(), []);

  useFrame((_, delta) => {
    if (!mesh.current) {
      return;
    }
    const shot = practice.lastShot;
    const point = shot
      ? practice.phase === "flying"
        ? flightPoint(shot, practice.flightTime)
        : shot.arc[shot.arc.length - 1]
      : REST_BALL;
    mesh.current.position.set(point.x, point.y, point.z);
    mesh.current.rotation.x += delta * 2.4;
    mesh.current.rotation.y += delta * 1.8;
  });

  return (
    <mesh ref={mesh} position={[REST_BALL.x, REST_BALL.y, REST_BALL.z]} castShadow>
      <sphereGeometry args={[BALL_RADIUS, 32, 24]} />
      <meshStandardMaterial map={map} roughness={0.48} metalness={0.02} />
    </mesh>
  );
}

function AimLine({ practice }: { practice: PracticeState }) {
  const line = useRef<THREE.Line>(null);
  const object = useMemo(
    () =>
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
        new THREE.LineBasicMaterial({ color: "#ffe08a" }),
      ),
    [],
  );

  useFrame(() => {
    const current = line.current;
    if (!current) {
      return;
    }
    const reading = readMeter(practice);
    current.geometry.setFromPoints([
      new THREE.Vector3(0, 0.04, 0.2),
      new THREE.Vector3(reading.direction * 2.6, 0.04, 11.6),
    ]);
  });

  return <primitive ref={line} object={object} />;
}

function ShotArc({ practice }: { practice: PracticeState }) {
  const line = useRef<THREE.Line>(null);
  const object = useMemo(
    () => new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: "#fff4d6" })),
    [],
  );

  useFrame(() => {
    const current = line.current;
    if (!current) {
      return;
    }
    const shot = practice.lastShot;
    if (!shot) {
      current.visible = false;
      return;
    }
    current.visible = true;
    current.geometry.setFromPoints(shot.arc.map((point) => new THREE.Vector3(point.x, point.y, point.z)));
  });

  return <primitive ref={line} object={object} />;
}
