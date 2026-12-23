/* eslint-disable react/no-unknown-property */
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { isMakeCelebration, type PracticeState } from "./freeThrow";

const SEAT_COLORS = ["#2c4a6e", "#3a5d86", "#243e5c"];
const SHIRT_COLORS = ["#d94b3a", "#2f7d4a", "#e0b03a", "#3d6fbf", "#c45b9a", "#efe6d6", "#2a2a2a", "#e8772e"];
const SKIN_COLORS = ["#f0c7a0", "#c68642", "#8d5524", "#e8b894", "#a86b3c"];
const CONFETTI_COLORS = ["#ff4d6d", "#ffd166", "#4cc9f0", "#80ed99", "#f72585", "#ffffff", "#ff9f1c", "#b5179e", "#ffbe0b", "#3a86ff"];
const ROW_COUNT = 5;
const STAND_START_Z = 16.85;
const SIDE_START_X = 8.15;
const NEAR_START_Z = -6.4;
const COURT_CONFETTI_COUNT = 140;

type StandSide = "far" | "near" | "left" | "right";

type SpectatorSpec = {
  x: number;
  y: number;
  z: number;
  rotationY: number;
  shirt: string;
  skin: string;
  occupied: boolean;
  side: StandSide;
};

type CourtConfettiPiece = {
  origin: THREE.Vector3;
  target: THREE.Vector3;
  color: string;
  spin: number;
  delay: number;
  sway: number;
  phase: number;
  duration: number;
  scale: number;
};

export function Stadium({ practice }: { practice: PracticeState }) {
  const seats = useMemo(() => buildSeats(), []);
  const crowd = useMemo(() => seats.filter((seat) => seat.occupied), [seats]);

  return (
    <group>
      {/* Far end, behind the hoop */}
      <mesh position={[0, 1.7, 20.35]} receiveShadow>
        <boxGeometry args={[24.6, 4.6, 0.28]} />
        <meshStandardMaterial color="#1a2740" roughness={0.82} />
      </mesh>
      <mesh position={[0, 0.08, 16.7]} receiveShadow>
        <boxGeometry args={[19.4, 0.16, 0.7]} />
        <meshStandardMaterial color="#2a1d16" roughness={0.78} />
      </mesh>
      {/* Side walls */}
      <mesh position={[-12.05, 1.7, 5.2]} receiveShadow>
        <boxGeometry args={[0.28, 4.6, 30.6]} />
        <meshStandardMaterial color="#1a2740" roughness={0.82} />
      </mesh>
      <mesh position={[12.05, 1.7, 5.2]} receiveShadow>
        <boxGeometry args={[0.28, 4.6, 30.6]} />
        <meshStandardMaterial color="#1a2740" roughness={0.82} />
      </mesh>
      {/* Near end, behind the camera */}
      <mesh position={[0, 1.7, -9.9]} receiveShadow>
        <boxGeometry args={[24.6, 4.6, 0.28]} />
        <meshStandardMaterial color="#1a2740" roughness={0.82} />
      </mesh>

      {Array.from({ length: ROW_COUNT }, (_, row) => {
        const y = 0.22 + row * 0.38;
        const farZ = STAND_START_Z + row * 0.72;
        const nearZ = NEAR_START_Z - row * 0.72;
        const sideX = SIDE_START_X + row * 0.72;
        return (
          <group key={`row-${row}`}>
            <StandRow position={[0, y, farZ]} length={sideX * 2 + 0.7} axis="x" back={0.28} />
            <StandRow position={[0, y, nearZ]} length={sideX * 2 + 0.7} axis="x" back={-0.28} />
            <StandRow position={[-sideX, y, (farZ + nearZ) / 2]} length={farZ - nearZ + 0.7} axis="z" back={-0.28} />
            <StandRow position={[sideX, y, (farZ + nearZ) / 2]} length={farZ - nearZ + 0.7} axis="z" back={0.28} />
          </group>
        );
      })}

      {seats.map((seat, index) => (
        <mesh
          key={`seat-${index}`}
          position={[seat.x, seat.y + 0.2, seat.z]}
          rotation={[0, seat.rotationY, 0]}
          castShadow
          receiveShadow
        >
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

function StandRow({
  position,
  length,
  axis,
  back,
}: {
  position: [number, number, number];
  length: number;
  axis: "x" | "z";
  back: number;
}) {
  const [x, y, z] = position;
  const bench: [number, number, number] = axis === "x" ? [length, 0.28, 0.7] : [0.7, 0.28, length];
  const rail: [number, number, number] = axis === "x" ? [length, 0.42, 0.12] : [0.12, 0.42, length];
  const railPosition: [number, number, number] = axis === "x" ? [x, y + 0.18, z + back] : [x + back, y + 0.18, z];
  return (
    <group>
      <mesh position={position} receiveShadow castShadow>
        <boxGeometry args={bench} />
        <meshStandardMaterial color="#3a2a22" roughness={0.7} />
      </mesh>
      <mesh position={railPosition} receiveShadow>
        <boxGeometry args={rail} />
        <meshStandardMaterial color="#2b211c" roughness={0.74} />
      </mesh>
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
    const wave = celebrating ? Math.sin(performance.now() / 140 + index) * 0.22 : 0;
    const raise = -2.15 * cheer.current + wave;
    if (leftArm.current) {
      leftArm.current.rotation.z = 0.35 + raise;
    }
    if (rightArm.current) {
      rightArm.current.rotation.z = -0.35 - raise;
    }
    if (body.current) {
      body.current.position.y =
        seat.y + 0.28 + cheer.current * 0.08 + Math.sin(performance.now() / 220 + index) * (0.012 + cheer.current * 0.04);
    }
  });

  return (
    <group ref={body} position={[seat.x, seat.y + 0.28, seat.z]} rotation={[0, seat.rotationY, 0]}>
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
      const progress = Math.min(1, t / piece.duration);
      const eased = 1 - (1 - progress) * (1 - progress);
      const arc = Math.sin(progress * Math.PI) * (1.1 + (index % 5) * 0.28);
      const flutter = Math.sin(t * 7 + piece.phase) * piece.sway * (1 - progress * 0.45);
      child.position.set(
        THREE.MathUtils.lerp(piece.origin.x, piece.target.x, eased) + flutter,
        THREE.MathUtils.lerp(piece.origin.y, piece.target.y, eased) + arc,
        THREE.MathUtils.lerp(piece.origin.z, piece.target.z, eased) + Math.cos(t * 5 + piece.phase) * piece.sway * 0.6,
      );
      child.rotation.x += delta * piece.spin;
      child.rotation.y += delta * piece.spin * 0.55;
      child.rotation.z += delta * piece.spin * 0.7;
      child.visible = t > 0;
    });
  });

  return (
    <group ref={group} visible={false}>
      {pieces.map((piece, index) => (
        <mesh key={`court-confetti-${index}`} position={piece.origin.toArray()} scale={piece.scale}>
          {index % 4 === 0 ? <boxGeometry args={[0.16, 0.025, 0.05]} /> : <boxGeometry args={[0.11, 0.02, 0.09]} />}
          <meshBasicMaterial color={piece.color} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
    </group>
  );
}

function spectator(x: number, y: number, z: number, rotationY: number, row: number, seat: number, side: StandSide): SpectatorSpec {
  return {
    x,
    y,
    z,
    rotationY,
    shirt: SHIRT_COLORS[(row * 3 + seat + side.length) % SHIRT_COLORS.length],
    skin: SKIN_COLORS[(row + seat * 2 + side.length) % SKIN_COLORS.length],
    occupied: (row + seat) % 5 !== 0,
    side,
  };
}

function buildSeats(): SpectatorSpec[] {
  const seats: SpectatorSpec[] = [];
  for (let row = 0; row < ROW_COUNT; row += 1) {
    const y = 0.22 + row * 0.38;
    const farZ = STAND_START_Z + row * 0.72;
    const nearZ = NEAR_START_Z - row * 0.72;
    const sideX = SIDE_START_X + row * 0.72;

    // End stands reach across to the side stands.
    const endHalf = sideX;
    const endSeats = Math.round((endHalf * 2) / 0.82) + 1;
    for (let seat = 0; seat < endSeats; seat += 1) {
      const x = -endHalf + (seat * (endHalf * 2)) / (endSeats - 1);
      seats.push(spectator(x, y, farZ, 0, row, seat, "far"));
      seats.push(spectator(x, y, nearZ, Math.PI, row, seat, "near"));
    }

    const sideSeats = Math.round((farZ - nearZ) / 0.86) + 1;
    for (let seat = 1; seat < sideSeats - 1; seat += 1) {
      const z = nearZ + (seat * (farZ - nearZ)) / (sideSeats - 1);
      // Face inward toward the court.
      seats.push(spectator(-sideX, y, z, Math.PI / 2, row, seat, "left"));
      seats.push(spectator(sideX, y, z, -Math.PI / 2, row, seat, "right"));
    }
  }
  return seats;
}

function buildCourtConfetti(crowd: SpectatorSpec[]): CourtConfettiPiece[] {
  const pieces: CourtConfettiPiece[] = [];
  for (let index = 0; index < COURT_CONFETTI_COUNT; index += 1) {
    const fan = crowd[(index * 7) % crowd.length];
    const inwardX = fan.side === "left" ? 1 : fan.side === "right" ? -1 : 0;
    const inwardZ = fan.side === "far" ? -1 : fan.side === "near" ? 1 : 0;
    const spread = 1.6 + ((index * 37) % 11) * 0.28;
    const along = (((index * 13) % 9) - 4) * 0.35;
    pieces.push({
      origin: new THREE.Vector3(fan.x + inwardX * 0.2, fan.y + 1.15, fan.z + inwardZ * 0.2),
      target: new THREE.Vector3(
        fan.x + inwardX * spread + (inwardZ !== 0 ? along : 0),
        0.08,
        fan.z + inwardZ * spread + (inwardX !== 0 ? along : 0),
      ),
      color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
      spin: 5 + (index % 6) * 1.3,
      delay: (index % 8) * 0.035,
      sway: 0.18 + (index % 4) * 0.08,
      phase: index * 0.7,
      duration: 0.85 + (index % 5) * 0.12,
      scale: 0.85 + (index % 3) * 0.25,
    });
  }
  return pieces;
}
