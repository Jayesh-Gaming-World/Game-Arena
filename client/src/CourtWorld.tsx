/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import backboardModel from "../assets/models/backboard.glb";
import ballModel from "../assets/models/ball.glb";
import courtModel from "../assets/models/court.glb";
import hoopModel from "../assets/models/hoop.glb";
import {
  flightPoint,
  HOOP_Y,
  readMeter,
  type PracticeState,
} from "./freeThrow";
import { loadCourtModel } from "./loadCourtModel";

const REST_BALL = { x: 0.34, y: 1.22, z: 0.62 };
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
      <Shooter />
      <AimLine practice={practice} />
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
    const positions = net.geometry.getAttribute("position") as THREE.BufferAttribute;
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
    const point = shot
      ? practice.phase === "flying"
        ? flightPoint(shot, practice.flightTime)
        : shot.arc[shot.arc.length - 1]
      : REST_BALL;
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
