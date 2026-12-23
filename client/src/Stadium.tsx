/* eslint-disable react/no-unknown-property */
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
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
      <mesh position={[0, 1.7, 20.35]} receiveShadow>
        <boxGeometry args={[24.6, 4.6, 0.28]} />
        <meshStandardMaterial color="#3b2a22" roughness={0.82} />
      </mesh>
      <mesh position={[0, 0.08, 16.7]} receiveShadow>
        <boxGeometry args={[19.4, 0.16, 0.7]} />
        <meshStandardMaterial color="#2a1d16" roughness={0.78} />
      </mesh>
      <mesh position={[-12.05, 1.7, 5.2]} receiveShadow>
        <boxGeometry args={[0.28, 4.6, 30.6]} />
        <meshStandardMaterial color="#3b2a22" roughness={0.82} />
      </mesh>
      <mesh position={[12.05, 1.7, 5.2]} receiveShadow>
        <boxGeometry args={[0.28, 4.6, 30.6]} />
        <meshStandardMaterial color="#3b2a22" roughness={0.82} />
      </mesh>
      <mesh position={[0, 1.7, -9.9]} receiveShadow>
        <boxGeometry args={[24.6, 4.6, 0.28]} />
        <meshStandardMaterial color="#3b2a22" roughness={0.82} />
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

      <Roof />
      <UpperWalls />
      <Seats seats={seats} />
      <Crowd crowd={crowd} practice={practice} />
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
      <mesh position={position} receiveShadow>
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

function UpperWalls() {
  const banners = [-7.5, -3.8, 0, 3.8, 7.5];
  return (
    <group>
      <mesh position={[0, 5.3, 20.2]}>
        <boxGeometry args={[24.6, 3.6, 0.3]} />
        <meshStandardMaterial color="#4a3326" roughness={0.8} />
      </mesh>
      <mesh position={[-12.05, 5.3, 5.2]}>
        <boxGeometry args={[0.3, 3.6, 30.6]} />
        <meshStandardMaterial color="#4a3326" roughness={0.8} />
      </mesh>
      <mesh position={[12.05, 5.3, 5.2]}>
        <boxGeometry args={[0.3, 3.6, 30.6]} />
        <meshStandardMaterial color="#4a3326" roughness={0.8} />
      </mesh>
      <mesh position={[0, 5.3, -9.9]}>
        <boxGeometry args={[24.6, 3.6, 0.3]} />
        <meshStandardMaterial color="#4a3326" roughness={0.8} />
      </mesh>
      <mesh position={[0, 4.15, 20.0]}>
        <boxGeometry args={[24.4, 0.18, 0.12]} />
        <meshStandardMaterial color="#c6a15b" roughness={0.45} metalness={0.3} />
      </mesh>
      {banners.map((x, index) => (
        <mesh key={`banner-${index}`} position={[x, 5.35, 19.98]}>
          <boxGeometry args={[1.5, 2.1, 0.08]} />
          <meshStandardMaterial color={index % 2 === 0 ? "#8e2f2a" : "#1f4e79"} roughness={0.7} />
        </mesh>
      ))}
      {[-4, 1.5, 7, 12.5].map((z, index) => (
        <group key={`side-banner-${index}`}>
          <mesh position={[-11.86, 5.35, z]}>
            <boxGeometry args={[0.08, 2.1, 1.5]} />
            <meshStandardMaterial color={index % 2 === 0 ? "#1f4e79" : "#8e2f2a"} roughness={0.7} />
          </mesh>
          <mesh position={[11.86, 5.35, z]}>
            <boxGeometry args={[0.08, 2.1, 1.5]} />
            <meshStandardMaterial color={index % 2 === 0 ? "#1f4e79" : "#8e2f2a"} roughness={0.7} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Roof() {
  const beams = useMemo(() => [-8.4, -2.8, 2.8, 8.4, 14.6], []);
  return (
    <group>
      <mesh position={[0, 7.15, 5.2]} receiveShadow>
        <boxGeometry args={[24.4, 0.28, 30.5]} />
        <meshStandardMaterial color="#243044" roughness={0.7} metalness={0.15} />
      </mesh>
      {beams.map((z) => (
        <mesh key={`beam-${z}`} position={[0, 6.85, z]}>
          <boxGeometry args={[24.2, 0.32, 0.28]} />
          <meshStandardMaterial color="#6b4a32" roughness={0.65} />
        </mesh>
      ))}
      <mesh position={[0, 6.7, 5.2]}>
        <boxGeometry args={[0.32, 0.32, 30.2]} />
        <meshStandardMaterial color="#6b4a32" roughness={0.65} />
      </mesh>
      {[-6.2, 6.2].flatMap((x) =>
        [-3.2, 5.2, 13.6].map((z) => (
          <group key={`lamp-${x}-${z}`} position={[x, 6.55, z]}>
            <mesh>
              <boxGeometry args={[1.4, 0.16, 0.7]} />
              <meshStandardMaterial color="#1c2430" roughness={0.5} />
            </mesh>
            <mesh position={[0, -0.1, 0]}>
              <boxGeometry args={[1.15, 0.06, 0.48]} />
              <meshBasicMaterial color="#ffe7b0" toneMapped={false} />
            </mesh>
          </group>
        )),
      )}
    </group>
  );
}

function Seats({ seats }: { seats: SpectatorSpec[] }) {
  const mesh = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    const current = mesh.current;
    if (!current) {
      return;
    }
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    seats.forEach((seat, index) => {
      dummy.position.set(seat.x, seat.y + 0.2, seat.z);
      dummy.rotation.set(0, seat.rotationY, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      current.setMatrixAt(index, dummy.matrix);
      current.setColorAt(index, color.set(SEAT_COLORS[index % SEAT_COLORS.length]));
    });
    current.instanceMatrix.needsUpdate = true;
    if (current.instanceColor) {
      current.instanceColor.needsUpdate = true;
    }
    current.computeBoundingSphere();
  }, [seats]);

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, seats.length]} receiveShadow frustumCulled={false}>
      <boxGeometry args={[0.52, 0.08, 0.42]} />
      <meshStandardMaterial color="#ffffff" roughness={0.55} />
    </instancedMesh>
  );
}

function Crowd({ crowd, practice }: { crowd: SpectatorSpec[]; practice: PracticeState }) {
  const torsos = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);
  const leftArms = useRef<THREE.InstancedMesh>(null);
  const rightArms = useRef<THREE.InstancedMesh>(null);
  const cheer = useRef(0);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const root = useMemo(() => new THREE.Object3D(), []);
  const arm = useMemo(() => new THREE.Object3D(), []);
  const part = useMemo(() => new THREE.Object3D(), []);

  useLayoutEffect(() => {
    const color = new THREE.Color();
    crowd.forEach((seat, index) => {
      torsos.current?.setColorAt(index, color.set(seat.shirt));
      heads.current?.setColorAt(index, color.set(seat.skin));
      leftArms.current?.setColorAt(index, color.set(seat.shirt));
      rightArms.current?.setColorAt(index, color.set(seat.shirt));
    });
    for (const mesh of [torsos.current, heads.current, leftArms.current, rightArms.current]) {
      if (mesh?.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }, [crowd]);

  useFrame((_, delta) => {
    const celebrating = isMakeCelebration(practice);
    cheer.current = THREE.MathUtils.damp(cheer.current, celebrating ? 1 : 0, celebrating ? 8 : 5, delta);
    const now = performance.now();
    const torso = torsos.current;
    const head = heads.current;
    const left = leftArms.current;
    const right = rightArms.current;
    if (!torso || !head || !left || !right) {
      return;
    }
    crowd.forEach((seat, index) => {
      const wave = celebrating ? Math.sin(now / 140 + index) * 0.22 : 0;
      const raise = -2.15 * cheer.current + wave;
      root.position.set(
        seat.x,
        seat.y + 0.28 + cheer.current * 0.08 + Math.sin(now / 220 + index) * (0.012 + cheer.current * 0.04),
        seat.z,
      );
      root.rotation.set(0, seat.rotationY, 0);
      root.updateMatrix();

      dummy.position.set(0, 0.28, 0);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      dummy.matrix.premultiply(root.matrix);
      torso.setMatrixAt(index, dummy.matrix);

      dummy.position.set(0, 0.62, 0);
      dummy.updateMatrix();
      dummy.matrix.premultiply(root.matrix);
      head.setMatrixAt(index, dummy.matrix);

      arm.position.set(-0.16, 0.42, 0);
      arm.rotation.set(0, 0, 0.35 + raise);
      arm.updateMatrix();
      part.position.set(0, -0.16, 0);
      part.rotation.set(0, 0, 0);
      part.updateMatrix();
      part.matrix.premultiply(arm.matrix).premultiply(root.matrix);
      left.setMatrixAt(index, part.matrix);

      arm.position.set(0.16, 0.42, 0);
      arm.rotation.set(0, 0, -0.35 - raise);
      arm.updateMatrix();
      part.position.set(0, -0.16, 0);
      part.rotation.set(0, 0, 0);
      part.updateMatrix();
      part.matrix.premultiply(arm.matrix).premultiply(root.matrix);
      right.setMatrixAt(index, part.matrix);
    });
    torso.instanceMatrix.needsUpdate = true;
    head.instanceMatrix.needsUpdate = true;
    left.instanceMatrix.needsUpdate = true;
    right.instanceMatrix.needsUpdate = true;
  });

  return (
    <group>
      <instancedMesh ref={torsos} args={[undefined, undefined, crowd.length]} frustumCulled={false}>
        <cylinderGeometry args={[0.13, 0.16, 0.46, 10]} />
        <meshStandardMaterial color="#ffffff" roughness={0.62} />
      </instancedMesh>
      <instancedMesh ref={heads} args={[undefined, undefined, crowd.length]} frustumCulled={false}>
        <sphereGeometry args={[0.13, 12, 10]} />
        <meshStandardMaterial color="#ffffff" roughness={0.58} />
      </instancedMesh>
      <instancedMesh ref={leftArms} args={[undefined, undefined, crowd.length]} frustumCulled={false}>
        <cylinderGeometry args={[0.04, 0.045, 0.32, 8]} />
        <meshStandardMaterial color="#ffffff" roughness={0.62} />
      </instancedMesh>
      <instancedMesh ref={rightArms} args={[undefined, undefined, crowd.length]} frustumCulled={false}>
        <cylinderGeometry args={[0.04, 0.045, 0.32, 8]} />
        <meshStandardMaterial color="#ffffff" roughness={0.62} />
      </instancedMesh>
    </group>
  );
}

function StandConfetti({ practice, crowd }: { practice: PracticeState; crowd: SpectatorSpec[] }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const started = useRef(false);
  const elapsed = useRef(0);
  const pieces = useMemo(() => buildCourtConfetti(crowd), [crowd]);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useLayoutEffect(() => {
    const current = mesh.current;
    if (!current) {
      return;
    }
    const color = new THREE.Color();
    pieces.forEach((piece, index) => {
      current.setColorAt(index, color.set(piece.color));
    });
    if (current.instanceColor) {
      current.instanceColor.needsUpdate = true;
    }
  }, [pieces]);

  useFrame((_, delta) => {
    const current = mesh.current;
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
    pieces.forEach((piece, index) => {
      const t = Math.max(0, elapsed.current - piece.delay);
      const progress = Math.min(1, t / piece.duration);
      const eased = 1 - (1 - progress) * (1 - progress);
      const arc = Math.sin(progress * Math.PI) * (1.1 + (index % 5) * 0.28);
      const flutter = Math.sin(t * 7 + piece.phase) * piece.sway * (1 - progress * 0.45);
      dummy.position.set(
        THREE.MathUtils.lerp(piece.origin.x, piece.target.x, eased) + flutter,
        THREE.MathUtils.lerp(piece.origin.y, piece.target.y, eased) + arc,
        THREE.MathUtils.lerp(piece.origin.z, piece.target.z, eased) + Math.cos(t * 5 + piece.phase) * piece.sway * 0.6,
      );
      dummy.rotation.set(t * piece.spin, t * piece.spin * 0.55, t * piece.spin * 0.7);
      const visible = t > 0 ? piece.scale : 0;
      if (index % 4 === 0) {
        dummy.scale.set(visible * 1.45, visible, visible * 0.55);
      } else {
        dummy.scale.set(visible, visible, visible);
      }
      dummy.updateMatrix();
      current.setMatrixAt(index, dummy.matrix);
    });
    current.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, pieces.length]} visible={false} frustumCulled={false}>
      <boxGeometry args={[0.11, 0.02, 0.09]} />
      <meshBasicMaterial color="#ffffff" toneMapped={false} side={THREE.DoubleSide} />
    </instancedMesh>
  );
}

function spectator(x: number, y: number, z: number, rotationY: number, row: number, seat: number, side: StandSide): SpectatorSpec {
  return {
    x,
    y,
    z,
    rotationY,
    shirt: SHIRT_COLORS[(row * 3 + seat + side.length) % SHIRT_COLORS.length],
    skin: SKIN_COLORS[(row + seat * 2 + side.length) % SHIRT_COLORS.length],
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
