/* eslint-disable react/no-unknown-property */
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useSpectatorGeometry } from "./ArenaLights";
import { isMakeCelebration, type PracticeState } from "./freeThrow";
import { useGraphicsQuality } from "./graphicsQuality";

// Deep, low-key stands: the crowd sits back in shadow so the lit court and hoop lead the picture.
const SEAT_COLORS = ["#14284f", "#19315e", "#102142"];
const HAIR_COLORS = ["#140e0a", "#24170f", "#3d2a19", "#0b0b0b", "#6b5530"];
const SHIRT_COLORS = ["#7a2f28", "#22503a", "#8a6f2c", "#284876", "#6e3658", "#8d8878", "#20222a", "#8a4a1f"];
const SKIN_COLORS = ["#a5836a", "#855a33", "#5a3a20", "#9d7a62", "#724a2b"];
const BANNERS = [
  ["FAST HOOPS", "CHAMPIONS", "#7d1f1b"],
  ["BUZZER", "BEATERS", "#163b66"],
  ["FAST HOOPS", "ALL-STARS", "#0f2348"],
  ["PERFECT", "10 / 10", "#163b66"],
  ["FAST HOOPS", "HALL OF FAME", "#7d1f1b"],
] as const;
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
  const { low, medium } = useGraphicsQuality();
  const seats = useMemo(() => buildSeats(), []);
  // Medium seats every other spectator.
  const crowd = useMemo(() => seats.filter((seat) => seat.occupied).filter((_, index) => !medium || index % 2 === 0), [seats, medium]);

  return (
    <group>
      <mesh position={[0, 1.7, 20.35]} receiveShadow>
        <boxGeometry args={[24.6, 4.6, 0.28]} />
        <meshStandardMaterial color="#0e1220" roughness={0.82} />
      </mesh>
      <mesh position={[0, 0.08, 16.7]} receiveShadow>
        <boxGeometry args={[19.4, 0.16, 0.7]} />
        <meshStandardMaterial color="#10141f" roughness={0.78} />
      </mesh>
      <mesh position={[-12.05, 1.7, 5.2]} receiveShadow>
        <boxGeometry args={[0.28, 4.6, 30.6]} />
        <meshStandardMaterial color="#0e1220" roughness={0.82} />
      </mesh>
      <mesh position={[12.05, 1.7, 5.2]} receiveShadow>
        <boxGeometry args={[0.28, 4.6, 30.6]} />
        <meshStandardMaterial color="#0e1220" roughness={0.82} />
      </mesh>
      <mesh position={[0, 1.7, -9.9]} receiveShadow>
        <boxGeometry args={[24.6, 4.6, 0.28]} />
        <meshStandardMaterial color="#0e1220" roughness={0.82} />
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
      {low ? null : (
        <>
          <Crowd key={crowd.length} crowd={crowd} practice={practice} />
          <StandConfetti practice={practice} crowd={crowd} />
          <CameraFlashes practice={practice} crowd={crowd} />
        </>
      )}
      <UpperRibbon />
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
        <meshStandardMaterial color="#232a3d" roughness={0.7} />
      </mesh>
      <mesh position={railPosition} receiveShadow>
        <boxGeometry args={rail} />
        <meshStandardMaterial color="#c9822f" roughness={0.74} />
      </mesh>
    </group>
  );
}

function UpperWalls() {
  const banners = [-7.5, -3.8, 0, 3.8, 7.5];
  const art = useMemo(() => BANNERS.map(([top, bottom, color]) => bannerTexture(top, bottom, color)), []);
  return (
    <group>
      <mesh position={[0, 5.3, 20.2]}>
        <boxGeometry args={[24.6, 3.6, 0.3]} />
        <meshStandardMaterial color="#0b0f1c" roughness={0.8} />
      </mesh>
      <mesh position={[-12.05, 5.3, 5.2]}>
        <boxGeometry args={[0.3, 3.6, 30.6]} />
        <meshStandardMaterial color="#0b0f1c" roughness={0.8} />
      </mesh>
      <mesh position={[12.05, 5.3, 5.2]}>
        <boxGeometry args={[0.3, 3.6, 30.6]} />
        <meshStandardMaterial color="#0b0f1c" roughness={0.8} />
      </mesh>
      <mesh position={[0, 5.3, -9.9]}>
        <boxGeometry args={[24.6, 3.6, 0.3]} />
        <meshStandardMaterial color="#0b0f1c" roughness={0.8} />
      </mesh>
      <mesh position={[0, 4.15, 20.0]}>
        <boxGeometry args={[24.4, 0.18, 0.12]} />
        <meshStandardMaterial color="#c6a15b" roughness={0.45} metalness={0.3} />
      </mesh>
      {banners.map((x, index) => (
        <group key={x} position={[x, 5.3, 19.96]} rotation={[0, Math.PI, 0]}>
          <Banner map={art[index]} />
        </group>
      ))}
      {[-4, 1.5, 7, 12.5].map((z, index) => (
        <group key={z}>
          <group position={[-11.84, 5.3, z]} rotation={[0, Math.PI / 2, 0]}>
            <Banner map={art[index % art.length]} />
          </group>
          <group position={[11.84, 5.3, z]} rotation={[0, -Math.PI / 2, 0]}>
            <Banner map={art[(index + 2) % art.length]} />
          </group>
        </group>
      ))}
    </group>
  );
}

function Banner({ map }: { map: THREE.Texture }) {
  return (
    <>
      <mesh>
        <planeGeometry args={[1.5, 2.1]} />
        <meshStandardMaterial map={map} emissive="#ffffff" emissiveMap={map} emissiveIntensity={0.16} roughness={0.85} transparent alphaTest={0.5} />
      </mesh>
      <mesh position={[0, 1.08, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.025, 0.025, 1.64, 10]} />
        <meshStandardMaterial color="#c6a15b" roughness={0.3} metalness={0.9} />
      </mesh>
    </>
  );
}

function bannerTexture(top: string, bottom: string, color: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 448;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const shape = (inset: number) => {
      ctx.beginPath();
      ctx.moveTo(inset, inset);
      ctx.lineTo(320 - inset, inset);
      ctx.lineTo(320 - inset, 380 - inset / 2);
      ctx.lineTo(160, 448 - inset);
      ctx.lineTo(inset, 380 - inset / 2);
      ctx.closePath();
    };
    shape(0);
    ctx.fillStyle = color;
    ctx.fill();
    shape(14);
    ctx.strokeStyle = "#e2bd6e";
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#fff3da";
    ctx.font = "900 50px system-ui, sans-serif";
    ctx.fillText(top, 160, 82, 270);
    ctx.fillStyle = "#e2bd6e";
    ctx.font = "800 36px system-ui, sans-serif";
    ctx.fillText(bottom, 160, 318, 270);
    // Basketball medallion.
    ctx.beginPath();
    ctx.arc(160, 200, 66, 0, Math.PI * 2);
    ctx.fillStyle = "#e8772e";
    ctx.fill();
    ctx.strokeStyle = "#2a1206";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(94, 200);
    ctx.lineTo(226, 200);
    ctx.moveTo(160, 134);
    ctx.lineTo(160, 266);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(72, 200, 62, -0.75, 0.75);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(248, 200, 62, Math.PI - 0.75, Math.PI + 0.75);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// Phone cameras popping in the dark stands.
function CameraFlashes({ crowd, practice }: { crowd: SpectatorSpec[]; practice: PracticeState }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const clock = useRef(0);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const fans = useMemo(() => crowd.filter((seat, index) => seat.side !== "near" && index % 7 === 0), [crowd]);

  useFrame((_, delta) => {
    const current = mesh.current;
    if (!current) return;
    clock.current += delta;
    const excited = isMakeCelebration(practice);
    fans.forEach((seat, index) => {
      const cycle = excited ? 0.55 : 6.5;
      const phase = (clock.current + ((index * 0.6180339) % 1) * cycle) % cycle;
      const size = phase < 0.09 ? Math.sin((phase / 0.09) * Math.PI) : 0;
      dummy.position.set(seat.x, seat.y + 0.78, seat.z);
      dummy.scale.setScalar(size);
      dummy.updateMatrix();
      current.setMatrixAt(index, dummy.matrix);
    });
    current.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, fans.length]} frustumCulled={false}>
      <sphereGeometry args={[0.035, 8, 6]} />
      <meshBasicMaterial color={[7, 7.5, 9]} />
    </instancedMesh>
  );
}

// Upper-tier LED ribbon under the banners, scrolling around three walls.
function UpperRibbon() {
  const runs = useMemo(
    () => [
      { position: [0, 3.55, 19.9] as const, rotation: Math.PI, length: 23.6 },
      { position: [-11.82, 3.55, 6] as const, rotation: Math.PI / 2, length: 27.6 },
      { position: [11.82, 3.55, 6] as const, rotation: -Math.PI / 2, length: 27.6 },
    ].map((run) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 64;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const back = ctx.createLinearGradient(0, 0, 1024, 0);
        back.addColorStop(0, "#1a0a02");
        back.addColorStop(0.5, "#041028");
        back.addColorStop(1, "#1a0a02");
        ctx.fillStyle = back;
        ctx.fillRect(0, 0, 1024, 64);
        ctx.font = "900 38px system-ui, sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#ff9a3c";
        ctx.fillText("FAST HOOPS", 40, 34);
        ctx.fillStyle = "#7fd8ff";
        ctx.fillText("▶ ▶ ▶", 370, 34);
        ctx.fillStyle = "#fff3da";
        ctx.fillText("MAKE IT COUNT", 600, 34);
        ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
        for (let x = 0; x < 1024; x += 4) ctx.fillRect(x, 0, 1, 64);
      }
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.repeat.set(run.length / 6.4, 1);
      texture.anisotropy = 8;
      return { ...run, texture };
    }),
    [],
  );
  useFrame((_, delta) => {
    for (const run of runs) run.texture.offset.x = (run.texture.offset.x - delta * 0.03) % 1;
  });
  return (
    <group>
      {runs.map((run) => (
        <mesh key={run.rotation} position={run.position} rotation={[0, run.rotation, 0]}>
          <planeGeometry args={[run.length, 0.4]} />
          <meshBasicMaterial map={run.texture} color={[1.5, 1.5, 1.5]} />
        </mesh>
      ))}
    </group>
  );
}

function Roof() {
  return (
    <group>
      <mesh position={[0, 7.15, 5.2]}>
        <boxGeometry args={[24.4, 0.28, 30.5]} />
        <meshStandardMaterial color="#0b0f1a" roughness={0.9} />
      </mesh>
      {[-10, -2.8, 4.4, 11.6, 18].map((z) => (
        <mesh key={`beam-${z}`} position={[0, 6.93, z]}>
          <boxGeometry args={[24.2, 0.18, 0.22]} />
          <meshStandardMaterial color="#1b2233" roughness={0.6} metalness={0.5} />
        </mesh>
      ))}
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
  const geometry = useSpectatorGeometry();
  const hair = useRef<THREE.InstancedMesh>(null);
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
      hair.current?.setColorAt(index, color.set(HAIR_COLORS[(index * 7) % HAIR_COLORS.length]));
    });
    for (const mesh of [torsos.current, heads.current, leftArms.current, rightArms.current, hair.current]) {
      if (mesh?.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }, [crowd, geometry]);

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
      hair.current?.setMatrixAt(index, dummy.matrix);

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
    if (hair.current) hair.current.instanceMatrix.needsUpdate = true;
    left.instanceMatrix.needsUpdate = true;
    right.instanceMatrix.needsUpdate = true;
  });

  if (!geometry) return null;

  return (
    <group>
      <instancedMesh ref={torsos} args={[geometry.torso, undefined, crowd.length]} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" roughness={0.82} envMapIntensity={0.35} />
      </instancedMesh>
      <instancedMesh ref={heads} args={[geometry.head, undefined, crowd.length]} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" roughness={0.82} envMapIntensity={0.35} />
      </instancedMesh>
      <instancedMesh ref={hair} args={[geometry.hair, undefined, crowd.length]} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" roughness={0.82} envMapIntensity={0.35} />
      </instancedMesh>
      <instancedMesh ref={leftArms} args={[geometry.arm, undefined, crowd.length]} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" roughness={0.82} envMapIntensity={0.35} />
      </instancedMesh>
      <instancedMesh ref={rightArms} args={[geometry.arm, undefined, crowd.length]} frustumCulled={false}>
        <meshStandardMaterial color="#ffffff" roughness={0.82} envMapIntensity={0.35} />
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

function dim(color: string, row: number) {
  return "#" + new THREE.Color(color).multiplyScalar(1 - row * 0.11).getHexString();
}

function spectator(x: number, y: number, z: number, rotationY: number, row: number, seat: number, side: StandSide): SpectatorSpec {
  return {
    x,
    y,
    z,
    rotationY,
    shirt: dim(SHIRT_COLORS[(row * 3 + seat + side.length) % SHIRT_COLORS.length], row),
    skin: dim(SKIN_COLORS[(row + seat * 2 + side.length) % SKIN_COLORS.length], row),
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
