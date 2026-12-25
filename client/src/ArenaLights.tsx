/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import scoreboardModel from "../assets/models/scoreboard.glb";
import spectatorModel from "../assets/models/spectator.glb";
import spotlightModel from "../assets/models/spotlight.glb";
import trussModel from "../assets/models/truss.glb";
import { SHOTS_PER_SESSION, type PracticeState } from "./freeThrow";
import { GameGateContext } from "./gameGateContext";
import { loadCourtModel } from "./loadCourtModel";

const FIXTURE_SCALE = 1.2;
const WARM = "#ffe6bd";
const COOL = "#cfe0ff";

type Fixture = { position: [number, number, number]; target: [number, number, number]; color: string; beam: number };

const RIGS = [
  { z: 9.6, y: 6.7, xs: [-7.6, -5.1, -2.7, 2.7, 5.1, 7.6], aimZ: 11.2, aimX: 0.3, beam: 0.17 },
  { z: 15.4, y: 6.72, xs: [-7.8, -4.9, -2.1, 2.1, 4.9, 7.8], aimZ: 13.6, aimX: 0.5, beam: 0.12 },
];

const FIXTURES: Fixture[] = RIGS.flatMap((rig) =>
  rig.xs.map((x, index) => ({
    // The clamp top sits 0.69 above the pivot, the truss is 0.17 half-height.
    position: [x, rig.y - 0.17 - 0.69 * FIXTURE_SCALE, rig.z] as [number, number, number],
    target: [x * rig.aimX, 0, rig.aimZ] as [number, number, number],
    color: index === 1 || index === 4 ? COOL : WARM,
    beam: rig.beam,
  })),
);

export function useModel(moduleId: number): THREE.Group | null {
  const gate = useContext(GameGateContext);
  const deferred = gate?.isDeferred(moduleId) ?? false;
  const [model, setModel] = useState<THREE.Group | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => loadCourtModel(moduleId).then((group) => {
      group.traverse((object) => {
        object.castShadow = false;
        object.receiveShadow = false;
      });
      if (!cancelled) setModel(group);
    }).catch(() => {
      if (!cancelled && deferred) gate?.reportFailure();
    });
    const stop = deferred && gate ? gate.whenPlayable(load) : undefined;
    if (!stop) void load();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [moduleId, deferred, gate]);
  return model;
}

export function useSpectatorGeometry() {
  const model = useModel(spectatorModel);
  return useMemo(() => {
    if (!model) return null;
    const get = (name: string) => {
      const mesh = model.getObjectByName(name) as THREE.Mesh;
      mesh.updateMatrix();
      return mesh.geometry.clone().applyMatrix4(mesh.matrix);
    };
    return { torso: get("Torso"), head: get("Head"), hair: get("Hair"), arm: get("Arm") };
  }, [model]);
}

function glowTexture(inner: string, mid: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(0.4, mid);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// A soft volumetric look: brightest through the middle of the cone, fading at its edges and toward the floor.
function beamMaterial(color: string, strength: number) {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) }, strength: { value: strength } },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vAlong;
      void main() {
        vAlong = uv.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 color;
      uniform float strength;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vAlong;
      void main() {
        float facing = abs(dot(normalize(vNormal), normalize(vView)));
        float fall = pow(vAlong, 1.6) * 0.92 + 0.05;
        float near = smoothstep(0.6, 3.0, length(vView));
        gl_FragColor = vec4(color, strength * pow(facing, 2.4) * fall * near);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

export function ArenaEnvironment() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    try {
      const generator = new THREE.PMREMGenerator(gl);
      target = generator.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = target.texture;
      scene.environmentIntensity = 0.24;
      generator.dispose();
    } catch {
      // Reflections are optional on devices without float render targets.
    }
    return () => {
      scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene]);
  return null;
}

export function ArenaLights() {
  const spotlight = useModel(spotlightModel);
  const truss = useModel(trussModel);
  const halo = useMemo(() => glowTexture("rgba(255,250,235,0.9)", "rgba(255,205,130,0.22)"), []);
  const pool = useMemo(() => glowTexture("rgba(255,236,200,0.85)", "rgba(255,210,150,0.34)"), []);
  const beamGeometry = useMemo(() => new THREE.CylinderGeometry(0.17, 1.35, 1, 32, 1, true).translate(0, -0.5, 0), []);

  const rigs = useMemo(
    () =>
      FIXTURES.map((fixture) => {
        const from = new THREE.Vector3(...fixture.position);
        const to = new THREE.Vector3(...fixture.target);
        const dir = to.clone().sub(from).normalize();
        const yaw = Math.atan2(dir.x, dir.z);
        const pitch = Math.atan2(-dir.y, Math.hypot(dir.x, dir.z));
        const lens = from.clone().addScaledVector(dir, 0.27 * FIXTURE_SCALE);
        return {
          ...fixture,
          yaw,
          pitch,
          lens,
          length: to.distanceTo(lens),
          quaternion: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir),
          material: beamMaterial(fixture.color, fixture.beam),
        };
      }),
    [],
  );

  const models = useMemo(() => {
    if (!spotlight) return null;
    return rigs.map((rig) => {
      const root = new THREE.Group();
      root.position.set(...rig.position);
      root.scale.setScalar(FIXTURE_SCALE);
      const mount = new THREE.Group();
      mount.rotation.y = rig.yaw;
      for (const name of ["Yoke", "Clamp"]) {
        const part = spotlight.getObjectByName(name);
        if (part) mount.add(part.clone());
      }
      const head = new THREE.Group();
      head.rotation.set(rig.pitch, rig.yaw, 0, "YXZ");
      for (const name of ["HeadShell", "HeadTrim", "Reflector", "Lens", "LensRing"]) {
        const part = spotlight.getObjectByName(name);
        if (part) head.add(part.clone());
      }
      root.add(mount, head);
      return root;
    });
  }, [spotlight, rigs]);

  const trusses = useMemo(() => {
    if (!truss) return null;
    return RIGS.flatMap((rig) =>
      Array.from({ length: 12 }, (_, index) => {
        const segment = truss.clone();
        segment.position.set(-11 + index * 2, rig.y, rig.z);
        return segment;
      }),
    );
  }, [truss]);

  return (
    <group>
      {trusses?.map((segment, index) => <primitive key={`truss-${index}`} object={segment} />)}
      {models?.map((model, index) => <primitive key={`fixture-${index}`} object={model} />)}
      {rigs.map((rig, index) => (
        <group key={`glow-${index}`} userData={{ lowHide: true }}>
          <mesh
            geometry={beamGeometry}
            material={rig.material}
            position={rig.lens}
            quaternion={rig.quaternion}
            scale={[1, rig.length, 1]}
            renderOrder={5}
          />
          <sprite position={rig.lens} scale={[1.15, 1.15, 1]} renderOrder={6}>
            <spriteMaterial map={halo} color={rig.color} transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0.75} toneMapped={false} />
          </sprite>
          <mesh position={[rig.target[0], 0.062 + index * 0.0004, rig.target[2]]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1}>
            <planeGeometry args={[3.6, 4.4]} />
            <meshBasicMaterial map={pool} color={rig.color} transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0.065} toneMapped={false} />
          </mesh>
        </group>
      ))}
      <group userData={{ lowHide: true }}>
        <CourtSpot from={[-3.4, 5.6, 8.2]} to={[0, 1.2, 11.4]} color={WARM} intensity={34} />
        <CourtSpot from={[3.6, 5.8, 13.8]} to={[0.4, 0, 10]} color={COOL} intensity={20} />
      </group>
    </group>
  );
}

function CourtSpot({ from, to, color, intensity }: { from: [number, number, number]; to: [number, number, number]; color: string; intensity: number }) {
  const target = useMemo(() => new THREE.Object3D(), []);
  target.position.set(...to);
  return (
    <>
      <primitive object={target} />
      <spotLight position={from} target={target} color={color} intensity={intensity} angle={0.62} penumbra={0.85} distance={16} decay={2} />
    </>
  );
}

export function Scoreboard({ practice }: { practice: PracticeState }) {
  const model = useModel(scoreboardModel);
  const shown = useRef("");
  const screen = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 342;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return { canvas, texture };
  }, []);

  useFrame(() => {
    const shot = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);
    const key = `${practice.makes}|${shot}|${practice.streak}`;
    const ctx = screen.canvas.getContext("2d");
    if (shown.current === key || !ctx) return;
    shown.current = key;
    const back = ctx.createLinearGradient(0, 0, 0, 342);
    back.addColorStop(0, "#101a33");
    back.addColorStop(1, "#05080f");
    ctx.fillStyle = back;
    ctx.fillRect(0, 0, 1024, 342);
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffcf6b";
    ctx.font = "900 62px system-ui, sans-serif";
    ctx.fillText("FAST HOOPS", 512, 78);
    ctx.fillStyle = "#e8772e";
    ctx.fillRect(80, 102, 864, 6);
    [["MAKES", String(practice.makes)], ["SHOT", `${shot}/${SHOTS_PER_SESSION}`], ["STREAK", String(practice.streak)]].forEach(([label, value], index) => {
      const x = 190 + index * 322;
      ctx.fillStyle = "#9fb4d8";
      ctx.font = "700 40px system-ui, sans-serif";
      ctx.fillText(label, x, 170);
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 120px system-ui, sans-serif";
      ctx.fillText(value, x, 290);
    });
    screen.texture.needsUpdate = true;
  });

  // Two boards, one each side of the hoop, so the backboard never hides the score.
  const bodies = useMemo(() => (model ? [model, model.clone()] : null), [model]);
  return (
    <>
      {[6.4, -6.4].map((x, index) => (
        <group key={x} position={[x, 5.0, 19.8]} rotation={[0, Math.PI, 0]} scale={0.78}>
          {bodies ? <primitive object={bodies[index]} /> : null}
          <mesh position={[0, 0, 0.04]}>
            <planeGeometry args={[6, 2]} />
            <meshBasicMaterial map={screen.texture} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </>
  );
}

// Two of the arena spotlights on their own truss, lighting the dartboard.
export function BoardSpotlights() {
  const spotlight = useModel(spotlightModel);
  const truss = useModel(trussModel);
  const halo = useMemo(() => glowTexture("rgba(255,250,235,0.85)", "rgba(255,205,130,0.18)"), []);
  const beamGeometry = useMemo(() => new THREE.CylinderGeometry(0.17, 1.2, 1, 32, 1, true).translate(0, -0.5, 0), []);
  const rigs = useMemo(
    () =>
      [-3.25, 3.25].map((x) => {
        const from = new THREE.Vector3(x, 2.69, 1.4);
        const to = new THREE.Vector3(x * 0.12, -0.3, 0);
        const dir = to.clone().sub(from).normalize();
        const lens = from.clone().addScaledVector(dir, 0.27);
        return {
          from,
          lens,
          length: to.distanceTo(lens),
          yaw: Math.atan2(dir.x, dir.z),
          pitch: Math.atan2(-dir.y, Math.hypot(dir.x, dir.z)),
          quaternion: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir),
          material: beamMaterial(WARM, 0.11),
        };
      }),
    [],
  );
  const parts = useMemo(() => {
    if (!spotlight || !truss) return null;
    const lamps = rigs.map((rig) => {
      const root = new THREE.Group();
      root.position.copy(rig.from);
      const mount = new THREE.Group();
      mount.rotation.y = rig.yaw;
      for (const name of ["Yoke", "Clamp"]) mount.add(spotlight.getObjectByName(name)!.clone());
      const head = new THREE.Group();
      head.rotation.set(rig.pitch, rig.yaw, 0, "YXZ");
      for (const name of ["HeadShell", "HeadTrim", "Reflector", "Lens", "LensRing"]) head.add(spotlight.getObjectByName(name)!.clone());
      root.add(mount, head);
      return root;
    });
    const bar = Array.from({ length: 6 }, (_, index) => {
      const segment = truss.clone();
      segment.position.set(-5 + index * 2, 3.55, 1.4);
      return segment;
    });
    return [...bar, ...lamps];
  }, [spotlight, truss, rigs]);

  return (
    <group>
      {parts?.map((part, index) => <primitive key={index} object={part} />)}
      {rigs.map((rig, index) => (
        <group key={index}>
          <mesh geometry={beamGeometry} material={rig.material} position={rig.lens} quaternion={rig.quaternion} scale={[1, rig.length, 1]} />
          <sprite position={rig.lens} scale={[0.85, 0.85, 1]}>
            <spriteMaterial map={halo} color={WARM} transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0.7} toneMapped={false} />
          </sprite>
        </group>
      ))}
    </group>
  );
}
