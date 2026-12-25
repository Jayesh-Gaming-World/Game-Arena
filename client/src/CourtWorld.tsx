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
  isMakeCelebration,
  SHOTS_PER_SESSION,
  type PracticeState,
  FLIGHT_SECONDS,
  shotTimeScale,
} from "./freeThrow";
import { loadCourtModel } from "./loadCourtModel";
import { copyPackedPositions } from "./netRest";
import { AdBoards, CourtFloor } from "./ArenaFloor";
import { ArenaPostFx, CourtReflection } from "./courtFx";
import { ArenaEnvironment, ArenaLights, Scoreboard } from "./ArenaLights";
import { Stadium } from "./Stadium";
import { useGraphicsQuality } from "./graphicsQuality";

const REST_BALL = { x: 0.28, y: 1.38, z: 0.78 };
const RELEASE_BALL = { x: 0.28, y: 1.55, z: 0.72 };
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
  const { high } = useGraphicsQuality();
  const models = useCourtModels();

  return (
    <>
      <color attach="background" args={["#070a12"]} />
      <fog attach="fog" args={["#070a12", 26, 54]} />
      <CameraRig practice={practice} />
      <hemisphereLight args={["#cbd8ff", "#4a2a18", 0.42]} />
      <KeyLight />
      <directionalLight color="#9eb6d8" intensity={0.28} position={[5, 3, 4]} />
      {/* Cool rim light from behind the stanchion, separating the hoop from the stands. */}
      <directionalLight color="#bcd2ff" intensity={0.45} position={[9, 7.5, 15]} />
      {/* Soft camera-side fill so the ball and hands read clearly at the line. */}
      <pointLight color="#ffe3c2" intensity={2.6} distance={4.5} decay={2} position={[-0.7, 2.5, -0.2]} />
      {/* Warm bounce from the court onto the underside of the rim and backboard. */}
      <pointLight color="#ffc98a" intensity={2.4} distance={9} decay={2} position={[0, 0.6, 8.6]} />
      {models ? (
        <>
          <CourtFloor model={models.court} />
          {high ? <CourtReflection /> : null}
          <MovingHoop practice={practice} hoop={models.hoop} backboard={models.backboard} />
          <Ball practice={practice} model={models.ball} />
        </>
      ) : null}
      <Stadium practice={practice} />
      <ArenaEnvironment />
      <ArenaReflectionMap />
      <ArenaLights />
      <Scoreboard practice={practice} />
      <AdBoards />
      <ShooterView practice={practice} />
      <AimArrow practice={practice} />
      <ShotArc practice={practice} />
      {high ? <ArenaPostFx /> : null}
    </>
  );
}


// One shadow-casting key with a tight frustum over the lane, so the ball and hoop get crisp,
// soft-edged contact shadows.
function KeyLight() {
  const target = useMemo(() => new THREE.Object3D(), []);
  target.position.set(0, 0, 7.6);
  return (
    <>
      <primitive object={target} />
      <directionalLight
        castShadow
        color="#fff1d6"
        intensity={1.45}
        position={[-3.6, 11, 3.2]}
        target={target}
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-near={2}
        shadow-camera-far={24}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={9}
        shadow-camera-bottom={-9}
        shadow-radius={3.5}
        shadow-bias={-0.0003}
        shadow-normalBias={0.025}
      />
    </>
  );
}

function eachMaterial(root: THREE.Object3D, visit: (material: THREE.Material, mesh: THREE.Mesh) => void) {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) visit(material, mesh);
  });
}

function dressBall(ball: THREE.Group) {
  eachMaterial(ball, (material) => {
    const leather = material as THREE.MeshPhysicalMaterial;
    if (!leather.isMeshStandardMaterial) return;
    // Full-grain leather: the roughness and foil metalness come from the packed ORM map,
    // the pebbles and recessed channels from the normal map.
    leather.roughness = 1;
    leather.metalness = leather.metalnessMap ? 1 : 0;
    leather.emissive = new THREE.Color("#000000");
    leather.envMapIntensity = 1.15;
    if (leather.map) leather.map.anisotropy = 8;
    if (leather.normalMap) leather.normalScale = new THREE.Vector2(1.1, 1.1);
    if (leather.isMeshPhysicalMaterial) {
      leather.clearcoat = 0.16;
      leather.clearcoatRoughness = 0.34;
    }
  });
}

function dressBackboard(backboard: THREE.Group) {
  eachMaterial(backboard, (material) => {
    const standard = material as THREE.MeshStandardMaterial;
    if (!standard.isMeshStandardMaterial) return;
    switch (standard.name) {
      case "Glass":
        // Clear tempered glass: faint tint, glossy reflections, still see-through.
        standard.roughness = 0.04;
        standard.metalness = 0;
        standard.envMapIntensity = 1.6;
        standard.opacity = 0.2;
        break;
      case "GlassFrame":
        standard.roughness = 0.24;
        standard.metalness = 0.95;
        standard.envMapIntensity = 1.35;
        break;
      case "GlassTarget":
        // Crisp shooter's square with a soft broadcast-style glow.
        standard.color.set("#ff5a1f");
        standard.emissive = new THREE.Color("#ff4a12");
        standard.emissiveIntensity = 0.5;
        standard.roughness = 0.35;
        break;
      case "GlassPad":
      case "PolePad":
        standard.roughness = 0.58;
        standard.envMapIntensity = 0.5;
        break;
      case "GlassPole":
        standard.roughness = 0.34;
        standard.metalness = 0.85;
        standard.envMapIntensity = 1.1;
        break;
      case "PoleTrim":
      case "PoleBolt":
        standard.envMapIntensity = 1.3;
        break;
      case "GlassEdge":
        standard.envMapIntensity = 1.8;
        standard.opacity = 0.7;
        break;
      case "BoardLed":
        standard.emissiveIntensity = 1.4;
        break;
      case "ClockShell":
      case "ClockGlass":
        standard.envMapIntensity = 1.4;
        break;
      default:
        break;
    }
  });
}

function ArenaReflectionMap() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    const build = () => {
      try {
        const studio = new THREE.Scene();
        studio.background = new THREE.Color("#1a120c");
        const panel = (color: string, strength: number, w: number, h: number, x: number, y: number, z: number) => {
          const mesh = new THREE.Mesh(
            new THREE.PlaneGeometry(w, h),
            new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), side: THREE.DoubleSide }),
          );
          mesh.position.set(x, y, z);
          mesh.lookAt(0, 2, 6);
          studio.add(mesh);
        };
        // Overhead arena lamp banks, warm from the scoreboard end, cool fill from the sides.
        for (const x of [-7, -3.5, 0, 3.5, 7]) {
          panel("#fff1dc", 7.0, 1.5, 0.9, x, 9, 10);
          panel("#eef3ff", 5.0, 1.2, 0.8, x, 9, 1);
        }
        panel("#ffe2bd", 3.0, 12, 0.7, 0, 7, 16);
        panel("#cfe0ff", 1.7, 1.2, 7, -10, 4, 4);
        panel("#ffd9b0", 1.5, 1.2, 7, 10, 4, 4);
        // LED ribbons and the warm lacquered floor.
        panel("#ff9a3c", 1.1, 18, 0.6, 0, 0.6, 17);
        panel("#3f7fd0", 0.9, 0.6, 18, -9, 0.6, 6);
        panel("#3f7fd0", 0.9, 0.6, 18, 9, 0.6, 6);
        panel("#8a5a34", 0.8, 18, 18, 0, -4, 6);
        const pmrem = new THREE.PMREMGenerator(gl);
        target = pmrem.fromScene(studio, 0.04);
        pmrem.dispose();
        scene.environment = target.texture;
        scene.environmentIntensity = 0.62;
      } catch {
        // Reflections are optional on devices without float render targets.
      }
    };
    // Run after the shared room environment mounts so the arena map wins.
    const frame = requestAnimationFrame(build);
    return () => {
      cancelAnimationFrame(frame);
      if (target && scene.environment === target.texture) scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene]);
  return null;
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
        dressBall(ball);
        dressBackboard(backboard);
        setModels({ ball, court, hoop, backboard });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return models;
}

// While a shot is live the camera chases the ball, then steps aside at the hoop to show
// what happened. It returns to the shooter for the next shot.
function CameraRig({ practice }: { practice: PracticeState }) {
  const camera = useThree((state) => state.camera);
  // Leave the lower third clear for the web shot controls, even on narrow phones.
  const web = typeof document !== "undefined";
  const lookY = web ? 1.48 : 2.15;
  const look = useRef(new THREE.Vector3(0, lookY, 10.2));
  const rig = useMemo(
    () => ({ position: new THREE.Vector3(), look: new THREE.Vector3(), direction: new THREE.Vector3(), home: true }),
    [],
  );

  useFrame((_, frameDelta) => {
    // Follow the slowed shot clock so the chase camera glides with the ball in slow motion.
    const delta = frameDelta * shotTimeScale(practice);
    const shot = practice.lastShot;
    const following = Boolean(shot) && (practice.phase === "flying" || practice.phase === "result");
    let positionRate = 7;
    let lookRate = 4;
    if (shot && following) {
      const { hoopX, hoopZ } = practice;
      const flying = practice.phase === "flying";
      const ball = flying ? flightPoint(shot, practice.flightTime) : shot.arc[shot.arc.length - 1];
      const first = shot.arc[0];
      const impact = shot.arc[Math.min(48, shot.arc.length - 1)];
      rig.direction.set(impact.x - first.x, 0, impact.z - first.z).normalize();
      positionRate = 10;
      lookRate = 14;
      if (flying && practice.flightTime < FLIGHT_SECONDS) {
        rig.position.set(
          ball.x - rig.direction.x * 1.25,
          THREE.MathUtils.clamp(ball.y + 0.3, 0.8, 4.6),
          Math.min(ball.z - rig.direction.z * 1.25, hoopZ - 2.1),
        );
        const settle = THREE.MathUtils.smoothstep(practice.flightTime / FLIGHT_SECONDS, 0.45, 1) * 0.5;
        rig.look.set(
          THREE.MathUtils.lerp(ball.x, hoopX, settle),
          THREE.MathUtils.lerp(ball.y, HOOP_Y, settle),
          THREE.MathUtils.lerp(ball.z + 0.5, hoopZ, settle),
        );
      } else {
        const side = hoopX > 0 ? -1 : 1;
        // Stay ahead of a ball that comes back toward the shooter, and keep it in the middle of the frame.
        rig.position.set(hoopX + side * 2.1, 3.3, Math.max(SHOOTER_Z, Math.min(hoopZ - 3.9, ball.z - 2.8)));
        rig.look.set(
          THREE.MathUtils.lerp(hoopX, ball.x, 0.75),
          THREE.MathUtils.lerp(HOOP_Y, ball.y, 0.7),
          THREE.MathUtils.lerp(hoopZ, ball.z, 0.75),
        );
        positionRate = 4.5;
        lookRate = 11;
      }
      rig.home = false;
    } else {
      rig.position.set(SHOOTER_X, web ? 1.62 : 1.95, SHOOTER_Z - (web ? 1.07 : 0.55));
      rig.look.set(practice.hoopX * 0.35, lookY, practice.hoopZ - 1.2);
    }

    if (!following && !rig.home) {
      // Cut straight back to the shooter so the next power read is not delayed by a camera swoop.
      camera.position.copy(rig.position);
      look.current.copy(rig.look);
      rig.home = true;
    } else if (following) {
      camera.position.lerp(rig.position, 1 - Math.exp(-positionRate * delta));
      look.current.lerp(rig.look, 1 - Math.exp(-lookRate * delta));
    } else {
      camera.position.copy(rig.position);
      look.current.lerp(rig.look, 1 - Math.exp(-lookRate * delta));
    }
    camera.lookAt(look.current);
  });
  return null;
}

const ARM_UP = new THREE.Vector3(0, 1, 0);

function placeLimb(limb: THREE.Group, from: THREE.Vector3, to: THREE.Vector3, dir: THREE.Vector3) {
  limb.position.copy(from);
  dir.subVectors(to, from);
  const length = Math.max(0.08, dir.length());
  dir.divideScalar(length);
  limb.quaternion.setFromUnitVectors(ARM_UP, dir);
  limb.scale.set(1, length, 1);
}

// The arms would sit inside the chase camera, so they only show from the shooting spot.
function ShooterView({ practice }: { practice: PracticeState }) {
  const group = useRef<THREE.Group>(null);
  useFrame(() => {
    if (group.current) group.current.visible = practice.phase !== "flying" && practice.phase !== "result";
  });
  return (
    <group ref={group}>
      <Shooter />
    </group>
  );
}

function Shooter() {
  const leftUpper = useRef<THREE.Group>(null);
  const leftFore = useRef<THREE.Group>(null);
  const rightUpper = useRef<THREE.Group>(null);
  const rightFore = useRef<THREE.Group>(null);
  const leftHand = useRef<THREE.Group>(null);
  const rightHand = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const scratch = useMemo(
    () => ({
      ball: new THREE.Vector3(),
      shoulder: new THREE.Vector3(),
      elbow: new THREE.Vector3(),
      hand: new THREE.Vector3(),
      dir: new THREE.Vector3(),
    }),
    [],
  );

  useFrame(() => {
    const raise = shooterPose.raise;
    heldBall(raise, scratch.ball);
    scratch.ball.x -= SHOOTER_X;
    scratch.ball.z -= SHOOTER_Z;
    if (body.current) {
      body.current.position.y = -Math.sin(raise * Math.PI) * 0.05 + raise * 0.04;
    }
    const lift = body.current?.position.y ?? 0;
    const sides: Array<[THREE.Group | null, THREE.Group | null, THREE.Group | null, number]> = [
      [leftUpper.current, leftFore.current, leftHand.current, -1],
      [rightUpper.current, rightFore.current, rightHand.current, 1],
    ];
    for (const [upper, fore, hand, side] of sides) {
      if (!upper || !fore || !hand) {
        continue;
      }
      const shootingHand = side > 0;
      scratch.shoulder.set(side * 0.2, 1.02, 0.02);
      scratch.elbow.set(side * (0.3 - raise * 0.04), 0.86 + raise * 0.12 - lift, 0.28 + raise * 0.08);
      scratch.hand.set(
        scratch.ball.x + side * (shootingHand ? 0.08 : 0.14),
        scratch.ball.y - (shootingHand ? 0.12 : 0.02) - lift,
        scratch.ball.z - (shootingHand ? 0.02 : 0.04),
      );
      placeLimb(upper, scratch.shoulder, scratch.elbow, scratch.dir);
      placeLimb(fore, scratch.elbow, scratch.hand, scratch.dir);
      hand.position.copy(scratch.hand);
      hand.rotation.x = raise * 0.7;
    }
  });

  return (
    <group ref={body} position={[SHOOTER_X, 0, SHOOTER_Z]}>
      <group ref={leftUpper}>
        <UpperArm />
      </group>
      <group ref={leftFore}>
        <ForeArm />
      </group>
      <group ref={leftHand}>
        <Hand side={-1} />
      </group>
      <group ref={rightUpper}>
        <UpperArm />
      </group>
      <group ref={rightFore}>
        <ForeArm />
      </group>
      <group ref={rightHand}>
        <Hand side={1} />
      </group>
    </group>
  );
}

const SKIN = "#c98d63";
const JERSEY = "#14315f";

// Limb meshes span y 0..1; placeLimb stretches them between the joints.
function UpperArm() {
  return (
    <>
      <mesh position={[0, 0.5, 0]} castShadow>
        <cylinderGeometry args={[0.034, 0.047, 1, 20, 1, true]} />
        <meshStandardMaterial color={SKIN} roughness={0.55} />
      </mesh>
      <mesh position={[0, 0.2, 0]}>
        <cylinderGeometry args={[0.052, 0.058, 0.4, 20, 1, true]} />
        <meshStandardMaterial color={JERSEY} roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.39, 0]}>
        <cylinderGeometry args={[0.0525, 0.0525, 0.035, 20, 1, true]} />
        <meshStandardMaterial color="#e8772e" roughness={0.6} />
      </mesh>
    </>
  );
}

function ForeArm() {
  return (
    <>
      <mesh position={[0, 0.5, 0]} castShadow>
        <cylinderGeometry args={[0.023, 0.036, 1, 20, 1, true]} />
        <meshStandardMaterial color={SKIN} roughness={0.55} />
      </mesh>
      <mesh position={[0, 0.9, 0]}>
        <cylinderGeometry args={[0.028, 0.029, 0.11, 20, 1, true]} />
        <meshStandardMaterial color="#f3efe6" roughness={0.85} />
      </mesh>
      <mesh>
        <sphereGeometry args={[0.035, 16, 12]} />
        <meshStandardMaterial color={SKIN} roughness={0.55} />
      </mesh>
    </>
  );
}

// Fingers run up the ball, palm behind it, thumb angled toward the middle.
function Hand({ side }: { side: number }) {
  return (
    <group>
      <mesh scale={[0.034, 0.042, 0.017]} castShadow>
        <sphereGeometry args={[1, 20, 14]} />
        <meshStandardMaterial color={SKIN} roughness={0.55} />
      </mesh>
      {[-0.024, -0.008, 0.008, 0.024].map((x, index) => (
        <mesh key={x} position={[x, 0.052 - Math.abs(index - 1.5) * 0.005, 0.006]} rotation={[0.22, 0, -x * 5]} castShadow>
          <capsuleGeometry args={[0.0072, 0.046, 4, 10]} />
          <meshStandardMaterial color={SKIN} roughness={0.55} />
        </mesh>
      ))}
      <mesh position={[-side * 0.038, 0.008, 0.012]} rotation={[0.2, 0, side * 0.85]} castShadow>
        <capsuleGeometry args={[0.0085, 0.036, 4, 10]} />
        <meshStandardMaterial color={SKIN} roughness={0.55} />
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
  useMemo(() => {
    const rim = hoop.getObjectByName("Rim");
    const bracket = hoop.getObjectByName("Bracket");
    const rimScale = 1.7;
    const boardScale = 1.4;
    // The enlarged rim reaches farther back, so the backboard sits just behind it.
    const rimRear = 0.248 * rimScale;
    const boardShiftZ = rimRear + 0.04 - 0.4;

    rim?.scale.set(rimScale, 1.35, rimScale);
    if (net) {
      const netScaleY = 1.12;
      net.scale.set(rimScale, netScaleY, rimScale);
      // Net vertices are stored in world space, so keep the top of the net on the rim.
      net.position.y = HOOP_Y * (1 - netScaleY);
    }

    backboard.scale.set(1, 1, 1);
    backboard.position.set(0, 0, 0);
    const boardParts = ["Board", "BoardEdge", "BoardLed", "FrameBottom", "FrameLeft", "FrameRight", "FrameTop", "Pad", "ShotClock", "Target"];
    for (const part of backboard.children) {
      const original = (part.userData.original ??= {
        position: part.position.clone(),
        scale: part.scale.clone(),
      }) as { position: THREE.Vector3; scale: THREE.Vector3 };
      part.position.copy(original.position);
      part.scale.copy(original.scale);
      if (boardParts.includes(part.name)) {
        part.position.x = original.position.x * boardScale;
        part.position.y = HOOP_Y + (original.position.y - HOOP_Y) * boardScale;
        part.position.z = original.position.z + boardShiftZ;
        part.scale.x = original.scale.x * boardScale;
        part.scale.y = original.scale.y * boardScale;
      } else if (part.name === "Arm") {
        part.position.y = HOOP_Y + (original.position.y - HOOP_Y) * boardScale;
        part.position.z = original.position.z + boardShiftZ;
      } else if (part.name === "BaseUnit") {
        part.position.z = original.position.z + boardShiftZ;
      } else if (part.name === "Pole") {
        const armLift = (3.18 - HOOP_Y) * (boardScale - 1);
        const poleTop = 3.1 + armLift;
        part.position.z = original.position.z + boardShiftZ;
        part.scale.y = original.scale.y * (poleTop / 3.1);
        part.position.y = poleTop / 2;
      }
    }

    if (bracket) {
      const original = (bracket.userData.original ??= {
        position: bracket.position.clone(),
        scale: bracket.scale.clone(),
      }) as { position: THREE.Vector3; scale: THREE.Vector3 };
      const front = rimRear - 0.06;
      const back = 0.4 + boardShiftZ + 0.02;
      bracket.position.set(original.position.x, original.position.y, (front + back) / 2);
      bracket.scale.set(original.scale.x * 1.25, original.scale.y * 1.2, (back - front) / 0.18);
    }
    rim?.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        const standard = material as THREE.MeshStandardMaterial;
        if (standard.color) {
          standard.color.set("#ff5a1f");
          standard.emissive = new THREE.Color("#ff4a12");
          // Powder-coated steel: mostly lit by the arena, with just enough glow to stay readable.
          standard.emissiveIntensity = 0.22;
          standard.roughness = 0.28;
          standard.metalness = 0.55;
          standard.envMapIntensity = 1.4;
        }
      }
    });
    if (net) {
      const cord = net.material as THREE.MeshStandardMaterial;
      cord.roughness = 0.8;
      cord.envMapIntensity = 0.5;
      cord.color.set("#d9d6cd");
      cord.emissive = new THREE.Color("#ffffff");
      cord.emissiveIntensity = 0.03;
    }
  }, [hoop, backboard, net]);

  const clock = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 112;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return { canvas, texture };
  }, []);
  useEffect(() => () => clock.texture.dispose(), [clock]);
  const clockShown = useRef(-1);
  const ledLevel = useRef(0);
  const rest = useMemo(() => {
    if (!net) {
      return null;
    }
    net.geometry = net.geometry.clone();
    const positions = net.geometry.getAttribute("position") as THREE.BufferAttribute;
    // Packed xyz even when the Medium/Low model stores positions interleaved with normals.
    return copyPackedPositions(positions);
  }, [net]);
  const swish = useRef(0);
  const swishing = useRef(false);
  const sawMake = useRef(false);

  useFrame((_, frameDelta) => {
    // The net ripple runs on the same slowed clock as the ball passing through it.
    const delta = frameDelta * shotTimeScale(practice);
    if (group.current) {
      group.current.position.x = practice.hoopX;
      group.current.position.z = practice.hoopZ;
    }

    // Shot clock: free throws left in the set, in seven-segment red.
    const left = Math.max(0, SHOTS_PER_SESSION - practice.shotIndex);
    const ctx = clockShown.current === left ? null : clock.canvas.getContext("2d");
    if (ctx) {
      clockShown.current = left;
      ctx.fillStyle = "#050305";
      ctx.fillRect(0, 0, 256, 112);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "900 96px ui-monospace, Menlo, monospace";
      ctx.fillStyle = "rgba(255, 40, 20, 0.14)";
      ctx.fillText("88", 128, 60);
      ctx.fillStyle = "#ff3a1e";
      ctx.fillText(String(left).padStart(2, "0"), 128, 60);
      clock.texture.needsUpdate = true;
    }

    // The backboard LEDs flare when a shot drops.
    const flare = isMakeCelebration(practice) ? 1 : 0;
    ledLevel.current = THREE.MathUtils.damp(ledLevel.current, flare, flare ? 14 : 4, frameDelta);
    const leds = backboard.getObjectByName("BoardLed") as THREE.Mesh | undefined;
    if (leds) (leds.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.75 + ledLevel.current * 3.5;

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
      Math.hypot(ball.x - practice.hoopX, ball.z - practice.hoopZ) < 0.45;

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
      <mesh position={[0, HOOP_Y + (4.105 - HOOP_Y) * 1.4, 0.4216 + 0.04 - 0.054]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[0.52, 0.228]} />
        <meshBasicMaterial map={clock.texture} color={[1.6, 1.6, 1.6]} />
      </mesh>
      <pointLight color="#fff6e8" intensity={1.5} distance={7} position={[0, 3.6, -1.1]} />
    </group>
  );
}

function fireTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const glow = ctx.createRadialGradient(32, 36, 2, 32, 32, 30);
    glow.addColorStop(0, "rgba(255, 244, 180, 1)");
    glow.addColorStop(0.35, "rgba(255, 150, 40, 0.75)");
    glow.addColorStop(0.7, "rgba(255, 70, 10, 0.28)");
    glow.addColorStop(1, "rgba(255, 40, 0, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const FIRE_FLAMES = 8;

function Ball({ practice, model }: { practice: PracticeState; model: THREE.Group }) {
  const group = useRef<THREE.Group>(null);
  const spin = useRef<THREE.Group>(null);
  const fire = useRef<THREE.Group>(null);
  const light = useRef<THREE.PointLight>(null);
  const strength = useRef(0);
  const clock = useRef(0);
  const texture = useMemo(() => fireTexture(), []);
  const flames = useMemo(
    () =>
      Array.from({ length: FIRE_FLAMES }, (_, index) => {
        const material = new THREE.SpriteMaterial({
          map: texture,
          color: index % 2 === 0 ? "#ffb347" : "#ff6a1a",
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          opacity: 0,
        });
        return material;
      }),
    [texture],
  );

  useEffect(() => {
    return () => {
      texture.dispose();
      flames.forEach((material) => material.dispose());
    };
  }, [texture, flames]);

  useFrame((_, frameDelta) => {
    // Ball spin and the streak fire slow down together with the ball in slow motion.
    const delta = frameDelta * shotTimeScale(practice);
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
    if (spin.current) {
      if (practice.phase === "flying" || practice.phase === "result") {
        spin.current.rotation.x += delta * 2.4;
        spin.current.rotation.y += delta * 1.8;
      } else {
        // Held at the line, the ball rests with its wordmark toward the shooter.
        spin.current.rotation.set(0, Math.PI / 4, 0);
      }
    }

    clock.current += delta;
    const streak = practice.streak;
    const desired = streak >= 3 ? Math.min(1, 0.45 + (streak - 3) * 0.14) : 0;
    strength.current = THREE.MathUtils.damp(strength.current, desired, desired > strength.current ? 3 : 6, delta);
    const heat = strength.current;
    if (fire.current) {
      fire.current.visible = heat > 0.01;
      fire.current.children.forEach((child, index) => {
        const flicker = 0.82 + Math.sin(clock.current * (9 + index) + index * 1.7) * 0.12 + Math.sin(clock.current * 17 + index) * 0.06;
        const angle = (index / FIRE_FLAMES) * Math.PI * 2 + clock.current * 1.4;
        const rise = (clock.current * 1.6 + index / FIRE_FLAMES) % 1;
        const radius = 0.1 + heat * 0.03;
        child.position.set(Math.cos(angle) * radius, 0.02 + rise * (0.12 + heat * 0.08), Math.sin(angle) * radius);
        const size = (0.16 + heat * 0.1) * (1 - rise * 0.45) * flicker;
        child.scale.set(size, size * 1.35, 1);
        const material = (child as THREE.Sprite).material as THREE.SpriteMaterial;
        material.opacity = heat * (0.55 - rise * 0.4) * flicker;
      });
    }
    if (light.current) {
      light.current.intensity = heat * (0.8 + Math.sin(clock.current * 11) * 0.15);
    }
  });

  return (
    <group ref={group} position={[REST_BALL.x, REST_BALL.y, REST_BALL.z]}>
      <group ref={spin}>
        <primitive object={model} />
      </group>
      <group ref={fire} visible={false}>
        {flames.map((material, index) => (
          <sprite key={index} material={material} />
        ))}
      </group>
      <pointLight ref={light} color="#ff8a2a" intensity={0} distance={1.4} decay={2} />
      {/* Camera-side kiss of light so the leather stays readable in flight. */}
      <pointLight color="#ffe6c8" intensity={0.32} distance={1.3} decay={2} position={[-0.15, 0.22, -0.42]} />
    </group>
  );
}

const AIM_ARROW_Y = 0.09;
const AIM_START_Z = 0.2;
const AIM_END_Z = 11.6;
const AIM_SHAFT_RADIUS = 0.042;
const AIM_OUTLINE_RADIUS = 0.085;
const AIM_HEAD_LENGTH = 0.58;
const AIM_HEAD_RADIUS = 0.17;
const AIM_OUTLINE_HEAD_RADIUS = 0.23;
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
        <meshBasicMaterial color="#ff5a1f" transparent opacity={0.22} depthWrite={false} />
      </mesh>
      <mesh ref={shaft} renderOrder={3}>
        <cylinderGeometry args={[AIM_SHAFT_RADIUS, AIM_SHAFT_RADIUS, 1, 18]} />
        <meshBasicMaterial color={[2.2, 0.22, 0.06]} transparent opacity={0.9} />
      </mesh>
      <mesh ref={outlineHead} renderOrder={2}>
        <coneGeometry args={[AIM_OUTLINE_HEAD_RADIUS, AIM_HEAD_LENGTH + 0.08, 18]} />
        <meshBasicMaterial color="#ff5a1f" transparent opacity={0.22} depthWrite={false} />
      </mesh>
      <mesh ref={head} renderOrder={3}>
        <coneGeometry args={[AIM_HEAD_RADIUS, AIM_HEAD_LENGTH, 18]} />
        <meshBasicMaterial color={[2.4, 0.3, 0.08]} />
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
    if (!shot || practice.phase !== "result") {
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
