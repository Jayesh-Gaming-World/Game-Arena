import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

// Lighting, reflections and material tuning for the Bullseye pub (the model itself is built by
// tools/blender/build_bullseye.py).

// How strongly each material picks up the pub reflection map.
const ENV: Record<string, number> = {
  Brass: 1.25,
  BrassDark: 1,
  BullSteel: 1.2,
  Wire: 0.8,
  Numbers: 0.9,
  Mahogany: 0.55,
  CabinetPanel: 0.25,
  Walnut: 0.5,
  Floor: 0.6,
  BoardFace: 0.12,
  Brick: 0.2,
  DartMat: 0.15,
};
const NO_CAST = new Set(["LampGlow", "BulbGlass", "ShadeInner", "SconceShade", "Brick", "Floor", "BoardFace", "CabinetPanel", "DartMat"]);

export function preparePub(scene: THREE.Group) {
  if (scene.userData.prepared) return;
  scene.userData.prepared = true;
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    mesh.receiveShadow = true;
    mesh.castShadow = !NO_CAST.has(material.name);
    material.envMapIntensity = ENV[material.name] ?? 0.5;
    for (const map of [material.map, material.normalMap, material.roughnessMap]) {
      if (map) map.anisotropy = 8;
    }
  });
}

export function polishDartMaterial(m: THREE.MeshStandardMaterial | undefined) {
  if (!m || m.userData.polished) return;
  m.userData.polished = true;
  if (m.name.startsWith("Flight")) {
    m.envMapIntensity = 0.7;
  } else {
    // Tungsten, steel and anodised aluminium live on their reflections.
    m.envMapIntensity = 1.6;
  }
  if (m.map) m.map.anisotropy = 8;
}

// A warm lounge to reflect: amber lamps, a soft ceiling panel and a cool window, so polished brass
// and steel show crisp highlights.
function loungeScene() {
  const room = new THREE.Scene();
  room.add(
    new THREE.Mesh(new THREE.BoxGeometry(20, 12, 20), new THREE.MeshBasicMaterial({ color: "#1c100a", side: THREE.BackSide })),
  );
  const panel = (color: string, power: number, w: number, h: number, at: [number, number, number]) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }),
    );
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel("#ffd9a8", 4.5, 7, 2.2, [0, 5.8, 4]);
  panel("#ffb466", 7, 1.4, 1.4, [-8, 2, 3]);
  panel("#ffc27a", 6, 1.4, 1.4, [8, 1.5, 4]);
  panel("#fff0dc", 2.2, 9, 3, [1, 1.5, 9.8]);
  panel("#8fa8d8", 1.4, 3, 4, [-9.8, 0, -2]);
  panel("#6a3a1c", 1.2, 14, 6, [0, -5.8, 2]);
  return room;
}

function softSprite(inner: string, outer: string) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, inner);
  g.addColorStop(0.35, outer);
  g.addColorStop(1, "rgba(255, 150, 60, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function Halo({ at, size, opacity }: { at: [number, number, number]; size: number; opacity: number }) {
  const map = useMemo(() => softSprite("rgba(255, 224, 170, 0.9)", "rgba(255, 170, 80, 0.25)"), []);
  if (!map) return null;
  return (
    <sprite position={at} scale={[size, size, 1]}>
      <spriteMaterial map={map} transparent depthWrite={false} opacity={opacity} blending={THREE.AdditiveBlending} />
    </sprite>
  );
}

// Slow dust turning over in the lamp light.
function DustMotes() {
  const ref = useRef<THREE.Points>(null);
  const positions = useMemo(() => {
    const array = new Float32Array(90 * 3);
    for (let i = 0; i < 90; i += 1) {
      array[i * 3] = (Math.random() - 0.5) * 4.6;
      array[i * 3 + 1] = -1.5 + Math.random() * 4.4;
      array[i * 3 + 2] = 0.3 + Math.random() * 2.4;
    }
    return array;
  }, []);
  const map = useMemo(() => softSprite("rgba(255, 236, 200, 1)", "rgba(255, 214, 160, 0.4)"), []);
  useFrame(({ clock }, delta) => {
    const points = ref.current;
    if (!points) return;
    const t = clock.getElapsedTime();
    const attribute = points.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < attribute.count; i += 1) {
      let y = attribute.getY(i) - 0.07 * Math.min(delta, 0.05);
      if (y < -1.6) y = 2.9;
      attribute.setY(i, y);
      attribute.setX(i, attribute.getX(i) + Math.sin(t * 0.6 + i) * 0.0005);
    }
    attribute.needsUpdate = true;
  });
  return (
    <points ref={ref} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial map={map ?? undefined} color="#ffd9a6" size={0.022} transparent opacity={0.4} depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
}

function Spot({
  from,
  to,
  ...props
}: {
  from: [number, number, number];
  to: [number, number, number];
  color: string;
  intensity: number;
  angle: number;
  penumbra: number;
  distance?: number;
  decay?: number;
  castShadow?: boolean;
}) {
  const light = useRef<THREE.SpotLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  useEffect(() => {
    target.position.set(...to);
    target.updateMatrixWorld();
    if (light.current) light.current.target = target;
  }, [target, to]);
  return (
    <>
      <primitive object={target} />
      <spotLight
        ref={light}
        position={from}
        {...props}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.00012}
        shadow-normalBias={0.008}
        shadow-radius={6}
        shadow-camera-near={0.5}
        shadow-camera-far={14}
      />
    </>
  );
}

export function PubAtmosphere() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    const room = loungeScene();
    try {
      const generator = new THREE.PMREMGenerator(gl);
      target = generator.fromScene(room, 0.03);
      scene.environment = target.texture;
      scene.environmentIntensity = 0.6;
      generator.dispose();
    } catch {
      // Reflections are optional on devices without float render targets.
    }
    return () => {
      scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene]);
  return (
    <>
      <hemisphereLight args={["#ffe2c0", "#3a2012", 0.55]} />
      {/* Cool fill from the room, so the shadows are not flat brown. */}
      <directionalLight position={[-5, 1.5, 6]} intensity={0.22} color="#b9ccff" />
      {/* Key light on the board: in front and a little high, so darts throw short, soft shadows. */}
      <Spot from={[0.5, 2.1, 6.0]} to={[0, -0.25, 0]} color="#ffe6c4" intensity={70} angle={0.64} penumbra={0.85} distance={16} decay={1.6} castShadow />
      {/* The brass lamp's own pool, spilling down the cabinet. */}
      <Spot from={[0, 3.0, 0.66]} to={[0, 0.3, -0.15]} color="#ffbe72" intensity={11} angle={1.05} penumbra={0.9} distance={8} decay={1.5} />
      <pointLight position={[0, 3.15, 0.35]} intensity={1.4} distance={4} color="#ffb060" />
      <pointLight position={[-5.95, 1.45, 0.55]} intensity={3} distance={5.5} color="#ff9d4a" />
      <pointLight position={[5.95, 1.45, 0.55]} intensity={3} distance={5.5} color="#ff9d4a" />
      <Halo at={[0, 2.94, 0.9]} size={1.0} opacity={0.3} />
      <Halo at={[-5.95, 1.42, 0.55]} size={1.5} opacity={0.18} />
      <Halo at={[5.95, 1.42, 0.55]} size={1.5} opacity={0.18} />
      <DustMotes />
    </>
  );
}
