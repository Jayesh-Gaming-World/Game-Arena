/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import backboardModel from "../assets/models/backboard.glb";
import ballModel from "../assets/models/ball.glb";
import courtModel from "../assets/models/court.glb";
import hoopModel from "../assets/models/hoop.glb";
import {
  AIM_REACH,
  flightPoint,
  HOOP_Y,
  readMeter,
  type PracticeState,
} from "./freeThrow";
import { loadCourtModel } from "./loadCourtModel";
import { Stadium } from "./Stadium";

const REST_BALL = { x: 0.28, y: 1.42, z: 0.7 };
const RELEASE_BALL = { x: 0.28, y: 1.85, z: 0.4 };
const SHOOTER_X = 0.28;
const SHOOTER_Z = 0.02;
const ARM_DOWN = new THREE.Vector3(0, -1, 0);
const shooterPose = { raise: 0 };
const heldPoint = new THREE.Vector3();

function heldBall(raise: number, out: THREE.Vector3) {
  return out.set(
    REST_BALL.x + (RELEASE_BALL.x - REST_BALL.x) * raise,
    REST_BALL.y + (RELEASE_BALL.y - REST_BALL.y) * raise,
    REST_BALL.z + (RELEASE_BALL.z - REST_BALL.z) * raise,
  );
}

const SWISH_SECONDS = 0.85;

type CourtModels = {
  ball: THREE.Group;
  court: THREE.Group;
  hoop: THREE.Group;
  backboard: THREE.Group;
};

export function CourtWorld({ practice }: { practice: PracticeState }) {
  const models = useCourtModels();

  return (
    <>
      <color attach="background" args={["#2a1c16"]} />
      <fog attach="fog" args={["#2a1c16", 30, 54]} />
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
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
      <directionalLight color="#9eb6d8" intensity={0.35} position={[5, 3, 4]} />
      {models ? (
        <>
          <primitive object={models.court} />
          <MovingHoop practice={practice} hoop={models.hoop} backboard={models.backboard} />
          <Ball practice={practice} model={models.ball} />
        </>
      ) : null}
      <Stadium practice={practice} />
      <Shooter />
      <AimArrow practice={practice} />
      <ShotArc practice={practice} />
    </>
  );
}

function useCourtModels(): CourtModels | null {
  const [models, setModels] = useState<CourtModels | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadCourtModel(ballModel),
      loadCourtModel(courtModel),
      loadCourtModel(hoopModel),
      loadCourtModel(backboardModel),
    ]).then(([ball, court, hoop, backboard]) => {
      if (!cancelled) {
        setModels({ ball, court, hoop, backboard });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return models;
}

function CameraRig({ practice }: { practice: PracticeState }) {
  const camera = useThree((state) => state.camera);
  const look = useRef(new THREE.Vector3(0, 2.15, 10.2));
  const target = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, delta) => {
    camera.position.set(SHOOTER_X, 1.95, SHOOTER_Z - 0.55);
    target.set(practice.hoopX * 0.35, 2.15, practice.hoopZ - 1.2);
    look.current.lerp(target, 1 - Math.exp(-4 * delta));
    camera.lookAt(look.current);
  });
  return null;
}

function Shooter() {
  const leftArm = useRef<THREE.Group>(null);
  const rightArm = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const hand = useMemo(() => new THREE.Vector3(), []);
  const dir = useMemo(() => new THREE.Vector3(), []);
  const ball = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const raise = shooterPose.raise;
    heldBall(raise, ball);
    if (body.current) {
      body.current.position.y = Math.sin(raise * Math.PI) * -0.04 + raise * 0.08;
    }
    const arms: Array<[THREE.Group | null, number]> = [
      [leftArm.current, -1],
      [rightArm.current, 1],
    ];
    for (const [arm, side] of arms) {
      if (!arm) {
        continue;
      }
      // Hands sit on either side of the ball while holding, then extend up on release.
      hand.set(ball.x + side * 0.13 - SHOOTER_X, ball.y - 0.04 - body.current!.position.y, ball.z - SHOOTER_Z);
      dir.set(hand.x - arm.position.x, hand.y - arm.position.y, hand.z - arm.position.z);
      const length = Math.max(0.2, dir.length());
      dir.divideScalar(length);
      arm.quaternion.setFromUnitVectors(ARM_DOWN, dir);
      arm.scale.set(1, length / 0.42, 1);
    }
  });

  return (
    <group ref={body} position={[SHOOTER_X, 0, SHOOTER_Z]}>
      <group visible={false}>
      <mesh position={[-0.09, 0.28, 0]} castShadow>
        <cylinderGeometry args={[0.06, 0.055, 0.56, 10]} />
        <meshStandardMaterial color="#1b2a44" roughness={0.6} />
      </mesh>
      <mesh position={[0.09, 0.28, 0]} castShadow>
        <cylinderGeometry args={[0.06, 0.055, 0.56, 10]} />
        <meshStandardMaterial color="#1b2a44" roughness={0.6} />
      </mesh>
      <mesh position={[0, 0.82, 0]} castShadow>
        <cylinderGeometry args={[0.16, 0.18, 0.58, 20]} />
        <meshStandardMaterial color="#1f4e79" roughness={0.55} />
      </mesh>
      <mesh position={[0, 1.28, 0]} castShadow>
        <sphereGeometry args={[0.15, 24, 18]} />
        <meshStandardMaterial color="#f0c7a0" roughness={0.6} />
      </mesh>
      </group>
      <group ref={leftArm} position={[-0.2, 1.05, 0]}>
        <mesh position={[0, -0.21, 0]} castShadow>
          <cylinderGeometry args={[0.032, 0.036, 0.42, 8]} />
          <meshStandardMaterial color="#1f4e79" roughness={0.55} />
        </mesh>
        <mesh position={[0, -0.42, 0]} castShadow>
          <sphereGeometry args={[0.04, 10, 8]} />
          <meshStandardMaterial color="#f0c7a0" roughness={0.6} />
        </mesh>
      </group>
      <group ref={rightArm} position={[0.2, 1.05, 0]}>
        <mesh position={[0, -0.21, 0]} castShadow>
          <cylinderGeometry args={[0.032, 0.036, 0.42, 8]} />
          <meshStandardMaterial color="#1f4e79" roughness={0.55} />
        </mesh>
        <mesh position={[0, -0.42, 0]} castShadow>
          <sphereGeometry args={[0.04, 10, 8]} />
          <meshStandardMaterial color="#f0c7a0" roughness={0.6} />
        </mesh>
      </group>
    </group>
  );
}

function MovingHoop({
  practice,
  hoop,
  backboard,
}: {
  practice: PracticeState;
  hoop: THREE.Group;
  backboard: THREE.Group;
}) {
  const group = useRef<THREE.Group>(null);
  const net = useMemo(() => hoop.getObjectByName("Net") as THREE.Mesh | undefined, [hoop]);
  const rest = useMemo(() => {
    if (!net) {
      return null;
    }
    net.geometry = net.geometry.clone();
    const positions = net.geometry.getAttribute("position") as THREE.BufferAttribute;
    return Float32Array.from(positions.array as ArrayLike<number>);
  }, [net]);
  const swish = useRef(0);
  const swishing = useRef(false);
  const sawMake = useRef(false);

  useFrame((_, delta) => {
    if (group.current) {
      group.current.position.x = THREE.MathUtils.damp(group.current.position.x, practice.hoopX, 7, delta);
      group.current.position.z = THREE.MathUtils.damp(group.current.position.z, practice.hoopZ, 7, delta);
    }

    const shot = practice.lastShot;
    const ball = shot
      ? practice.phase === "flying"
        ? flightPoint(shot, practice.flightTime)
        : shot.arc[shot.arc.length - 1]
      : null;
    const throughNet =
      Boolean(shot?.made) &&
      ball !== null &&
      ball.y < HOOP_Y + 0.02 &&
      Math.hypot(ball.x - practice.hoopX, ball.z - practice.hoopZ) < 0.28;

    if (throughNet && !sawMake.current) {
      swishing.current = true;
      swish.current = 0;
      sawMake.current = true;
    }
    if (!shot?.made || practice.phase === "ready" || practice.phase === "power" || practice.phase === "accuracy") {
      sawMake.current = false;
    }

    if (swishing.current) {
      swish.current += delta;
      if (swish.current >= SWISH_SECONDS) {
        swishing.current = false;
        swish.current = 0;
      }
    }

    if (!net || !rest) {
      return;
    }
    if (!swishing.current && !net.userData.swishActive) {
      return;
    }
    const positions = net.geometry.getAttribute("position") as THREE.BufferAttribute;
    net.userData.swishActive = swishing.current;
    const t = swishing.current ? swish.current / SWISH_SECONDS : 1;
    const envelope = swishing.current ? Math.sin(Math.min(1, t * 1.35) * Math.PI) * (1 - t * 0.35) : 0;
    for (let index = 0; index < positions.count; index += 1) {
      const x = rest[index * 3];
      const y = rest[index * 3 + 1];
      const z = rest[index * 3 + 2];
      const drop = Math.max(0, HOOP_Y - y);
      const wave = Math.sin(swish.current * 22 - drop * 14) * envelope;
      const flare = 1 + envelope * 0.22 * (drop / 0.48);
      positions.setXYZ(index, x * flare + wave * 0.012, y - envelope * drop * 0.18, z * flare + wave * 0.01);
    }
    positions.needsUpdate = true;
    net.geometry.computeVertexNormals();
  });

  return (
    <group ref={group} position={[practice.hoopX, 0, practice.hoopZ]}>
      <primitive object={hoop} />
      <primitive object={backboard} />
      <pointLight color="#fff6e8" intensity={6} distance={8} position={[0, 3.5, -0.6]} />
    </group>
  );
}

function Ball({ practice, model }: { practice: PracticeState; model: THREE.Group }) {
  const group = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (!group.current) {
      return;
    }
    const shot = practice.lastShot;
    const raising = practice.phase === "accuracy" || practice.phase === "flying";
    const followThrough = practice.phase === "result" && practice.resultTimer > 0.7;
    const target = raising || followThrough ? 1 : 0;
    shooterPose.raise = THREE.MathUtils.damp(shooterPose.raise, target, practice.phase === "flying" ? 18 : 9, delta);
    if (practice.phase === "flying" && practice.flightTime < 0.08) {
      shooterPose.raise = 1;
    }
    const point = shot
      ? practice.phase === "flying"
        ? flightPoint(shot, practice.flightTime)
        : shot.arc[shot.arc.length - 1]
      : heldBall(shooterPose.raise, heldPoint);
    group.current.position.set(point.x, point.y, point.z);
    group.current.rotation.x += delta * 2.4;
    group.current.rotation.y += delta * 1.8;
  });

  return (
    <group ref={group} position={[REST_BALL.x, REST_BALL.y, REST_BALL.z]}>
      <primitive object={model} />
    </group>
  );
}

const AIM_ARROW_Y = 0.12;
const AIM_START_Z = 0.2;
const AIM_END_Z = 11.6;
const AIM_SHAFT_RADIUS = 0.08;
const AIM_OUTLINE_RADIUS = 0.12;
const AIM_HEAD_LENGTH = 0.58;
const AIM_HEAD_RADIUS = 0.24;
const AIM_OUTLINE_HEAD_RADIUS = 0.31;
const AIM_Y_AXIS = new THREE.Vector3(0, 1, 0);

function AimArrow({ practice }: { practice: PracticeState }) {
  const group = useRef<THREE.Group>(null);
  const shaft = useRef<THREE.Mesh>(null);
  const outline = useRef<THREE.Mesh>(null);
  const head = useRef<THREE.Mesh>(null);
  const outlineHead = useRef<THREE.Mesh>(null);
  const start = useMemo(() => new THREE.Vector3(), []);
  const end = useMemo(() => new THREE.Vector3(), []);
  const direction = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const current = group.current;
    if (!current || !shaft.current || !outline.current || !head.current || !outlineHead.current) {
      return;
    }
    const reading = readMeter(practice);
    start.set(0, AIM_ARROW_Y, AIM_START_Z);
    end.set(reading.direction * AIM_REACH, AIM_ARROW_Y, AIM_END_Z);
    direction.subVectors(end, start);
    const length = direction.length();
    const aiming = practice.phase === "ready" || practice.phase === "power" || practice.phase === "accuracy";
    if (!aiming || length < 0.001) {
      current.visible = false;
      return;
    }
    current.visible = true;
    direction.multiplyScalar(1 / length);
    current.position.copy(start);
    current.quaternion.setFromUnitVectors(AIM_Y_AXIS, direction);

    const shaftLength = Math.max(0.4, length - AIM_HEAD_LENGTH);
    shaft.current.scale.set(1, shaftLength, 1);
    shaft.current.position.y = shaftLength / 2;
    outline.current.scale.set(1, shaftLength, 1);
    outline.current.position.y = shaftLength / 2;
    head.current.position.y = shaftLength + AIM_HEAD_LENGTH / 2;
    outlineHead.current.position.y = shaftLength + AIM_HEAD_LENGTH / 2;
  });

  return (
    <group ref={group}>
      <mesh ref={outline} renderOrder={2}>
        <cylinderGeometry args={[AIM_OUTLINE_RADIUS, AIM_OUTLINE_RADIUS, 1, 18]} />
        <meshBasicMaterial color="#5c0000" toneMapped={false} depthWrite={false} />
      </mesh>
      <mesh ref={shaft} renderOrder={3}>
        <cylinderGeometry args={[AIM_SHAFT_RADIUS, AIM_SHAFT_RADIUS, 1, 18]} />
        <meshBasicMaterial color="#ff1a1a" toneMapped={false} />
      </mesh>
      <mesh ref={outlineHead} renderOrder={2}>
        <coneGeometry args={[AIM_OUTLINE_HEAD_RADIUS, AIM_HEAD_LENGTH + 0.08, 18]} />
        <meshBasicMaterial color="#5c0000" toneMapped={false} depthWrite={false} />
      </mesh>
      <mesh ref={head} renderOrder={3}>
        <coneGeometry args={[AIM_HEAD_RADIUS, AIM_HEAD_LENGTH, 18]} />
        <meshBasicMaterial color="#ff2424" toneMapped={false} />
      </mesh>
    </group>
  );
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
    if (current.userData.arc !== shot.arc) {
      current.userData.arc = shot.arc;
      current.geometry.setFromPoints(shot.arc.map((point) => new THREE.Vector3(point.x, point.y, point.z)));
    }
  });

  return <primitive ref={line} object={object} />;
}
