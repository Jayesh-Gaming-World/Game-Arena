/* eslint-disable react/no-unknown-property */
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { isMakeCelebration, type PracticeState } from "./freeThrow";

const SEAT_COLORS = ["#2c4a6e", "#3a5d86", "#243e5c"];
const SHIRT_COLORS = ["#d94b3a", "#2f7d4a", "#e0b03a", "#3d6fbf", "#c45b9a", "#efe6d6", "#2a2a2a", "#e8772e"];
const SKIN_COLORS = ["#f0c7a0", "#c68642", "#8d5524", "#e8b894", "#a86b3c"];
const CONFETTI_COLORS = ["#ff4d6d", "#ffd166", "#4cc9f0", "#80ed99", "#f72585", "#ffffff", "#ff9f1c", "#b5179e"];
const ROW_COUNT = 5;
const SEATS_PER_ROW = 15;
const STAND_START_Z = 16.85;
const COURT_CONFETTI_COUNT = 16;

type SpectatorSpec = {
  x: number;
  y: number;
  z: number;
  shirt: string;
  skin: string;
  occupied: boolean;
};

type CourtConfettiPiece = {
  origin: THREE.Vector3;
  target: THREE.Vector3;
  color: string;
  spin: number;
  delay: number;
};

export function Stadium({ practice }: { practice: PracticeState }) {
  const seats = useMemo(() => buildSeats(), []);
  const crowd = useMemo(() => seats.filter((seat) => seat.occupied), [seats]);

  return (
    <group>
      <mesh position={[0, 1.7, 20.35]} receiveShadow>
        <boxGeometry args={[16.4, 4.6, 0.28]} />
        <meshStandardMaterial color="#1a2740" roughness={0.82} />
      </mesh>
      <mesh position={[0, 0.08, 16.7]} receiveShadow>
        <boxGeometry args={[16.2, 0.16, 0.7]} />
        <meshStandardMaterial color="#2a1d16" roughness={0.78} />
      </mesh>
      {Array.from({ length: ROW_COUNT }, (_, row) => {
        const z = STAND_START_Z + row * 0.72;
        const y = 0.22 + row * 0.38;
        return (
          <group key={`row-${row}`}>
            <mesh position={[0, y, z]} receiveShadow castShadow>
              <boxGeometry args={[13.6, 0.28, 0.7]} />
              <meshStandardMaterial color="#3a2a22" roughness={0.7} />
            </mesh>
            <mesh position={[0, y + 0.18, z + 0.28]} receiveShadow>
              <boxGeometry args={[13.6, 0.42, 0.12]} />
              <meshStandardMaterial color="#2b211c" roughness={0.74} />
            </mesh>
          </group>
        );
      })}
      {seats.map((seat, index) => (
        <mesh key={`seat-${index}`} position={[seat.x, seat.y + 0.2, seat.z - 0.04]} castShadow receiveShadow>
          <boxGeometry args={[0.52, 0.08, 0.42]} />
          <meshStandardMaterial color={SEAT_COLORS[index % SEAT_COLORS.length]} roughness={0.55} />
        </mesh>
      ))}
      {crowd.map((seat, index) => (
        <Spectator key={`fan-${index}`} seat={seat} index={index} practice={practice} />
      ))}
      <StandConfetti practice={practice} crowd={crowd} />
    </group>
  );
}

function Spectator({
  seat,
  index,
  practice,
}: {
  seat: SpectatorSpec;
  index: number;
  practice: PracticeState;
}) {
  const leftArm = useRef<THREE.Group>(null);
  const rightArm = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const cheer = useRef(0);

  useFrame((_, delta) => {
    const celebrating = isMakeCelebration(practice);
    cheer.current = THREE.MathUtils.damp(cheer.current, celebrating ? 1 : 0, celebrating ? 8 : 5, delta);
    const wave = celebrating ? Math.sin(performance.now() / 140 + index) * 0.18 : 0;
    const raise = -2.15 * cheer.current + wave;
    if (leftArm.current) {
      leftArm.current.rotation.z = 0.35 + raise;
    }
    if (rightArm.current) {
      rightArm.current.rotation.z = -0.35 - raise;
    }
    if (body.current) {
      body.current.position.y = seat.y + 0.28 + cheer.current * 0.08 + Math.sin(performance.now() / 220 + index) * cheer.current * 0.04;
    }
  });

  return (
    <group ref={body} position={[seat.x, seat.y + 0.28, seat.z]}>
      <mesh position={[0, 0.28, 0]} castShadow>
        <cylinderGeometry args={[0.13, 0.16, 0.46, 10]} />
        <meshStandardMaterial color={seat.shirt} roughness={0.62} />
      </mesh>
      <mesh position={[0, 0.62, 0]} castShadow>
        <sphereGeometry args={[0.13, 12, 10]} />
        <meshStandardMaterial color={seat.skin} roughness={0.58} />
      </mesh>
      <group ref={leftArm} position={[-0.16, 0.42, 0]}>
        <mesh position={[0, -0.16, 0]} castShadow>
          <cylinderGeometry args={[0.04, 0.045, 0.32, 8]} />
          <meshStandardMaterial color={seat.shirt} roughness={0.62} />
        </mesh>
      </group>
      <group ref={rightArm} position={[0.16, 0.42, 0]}>
        <mesh position={[0, -0.16, 0]} castShadow>
          <cylinderGeometry args={[0.04, 0.045, 0.32, 8]} />
          <meshStandardMaterial color={seat.shirt} roughness={0.62} />
        </mesh>
      </group>
    </group>
  );
}

function StandConfetti({ practice, crowd }: { practice: PracticeState; crowd: SpectatorSpec[] }) {
  const group = useRef<THREE.Group>(null);
  const started = useRef(false);
  const elapsed = useRef(0);
  const pieces = useMemo(() => buildCourtConfetti(crowd), [crowd]);

  useFrame((_, delta) => {
    const current = group.current;
    if (!current) {
      return;
    }
    const celebrating = isMakeCelebration(practice);
    if (celebrating && !started.current) {
      started.current = true;
      elapsed.current = 0;
    }
    if (!celebrating) {
      started.current = false;
      elapsed.current = 0;
      current.visible = false;
      return;
    }
    current.visible = true;
    elapsed.current += delta;
    current.children.forEach((child, index) => {
      const piece = pieces[index];
      const t = Math.max(0, elapsed.current - piece.delay);
      const progress = Math.min(1, t / 1.2);
      const arc = Math.sin(progress * Math.PI) * 1.35;
      child.position.set(
        THREE.MathUtils.lerp(piece.origin.x, piece.target.x, progress),
        THREE.MathUtils.lerp(piece.origin.y, piece.target.y, progress) + arc,
        THREE.MathUtils.lerp(piece.origin.z, piece.target.z, progress),
      );
      child.rotation.x += delta * piece.spin;
      child.rotation.z += delta * piece.spin * 0.7;
      child.visible = t > 0;
      if (progress >= 1) {
        child.position.copy(piece.target);
      }
    });
  });

  return (
    <group ref={group} visible={false}>
      {pieces.map((piece, index) => (
        <mesh key={`court-confetti-${index}`} position={piece.origin.toArray()} castShadow>
          <boxGeometry args={[0.12, 0.02, 0.08]} />
          <meshBasicMaterial color={piece.color} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function buildSeats(): SpectatorSpec[] {
  const seats: SpectatorSpec[] = [];
  for (let row = 0; row < ROW_COUNT; row += 1) {
    const z = STAND_START_Z + row * 0.72;
    const y = 0.22 + row * 0.38;
    const offset = row % 2 === 0 ? 0 : 0.28;
    for (let seat = 0; seat < SEATS_PER_ROW; seat += 1) {
      const x = -6.1 + seat * 0.86 + offset;
      const occupied = (row + seat) % 5 !== 0;
      seats.push({
        x,
        y,
        z,
        shirt: SHIRT_COLORS[(row * 3 + seat) % SHIRT_COLORS.length],
        skin: SKIN_COLORS[(row + seat * 2) % SKIN_COLORS.length],
        occupied,
      });
    }
  }
  return seats;
}

function buildCourtConfetti(crowd: SpectatorSpec[]): CourtConfettiPiece[] {
  const sources = crowd.filter((_, index) => index % 3 === 0).slice(0, COURT_CONFETTI_COUNT);
  return sources.map((fan, index) => ({
    origin: new THREE.Vector3(fan.x, fan.y + 1.05, fan.z - 0.2),
    target: new THREE.Vector3((index % 5) * 0.7 - 1.4, 0.08, 9.2 + (index % 4) * 0.85),
    color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
    spin: 6 + (index % 5),
    delay: (index % 6) * 0.08,
  }));
}
