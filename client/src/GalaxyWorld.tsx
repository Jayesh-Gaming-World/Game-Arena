/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { Asset } from "expo-asset";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import asteroidsModel from "../assets/models/galaxy-asteroids.glb";
import bossModel from "../assets/models/galaxy-boss.glb";
import droneModel from "../assets/models/galaxy-drone.glb";
import playerModel from "../assets/models/galaxy-player.glb";
import spaceArt from "../assets/galaxy/space.jpg";
import { getGraphicsQuality, useGraphicsQuality } from "./graphicsQuality";
import mediumSpaceArt from "../assets/galaxy/medium/space.jpg";
import { useModel } from "./ArenaLights";
import {
  boltTexture,
  createComposer,
  hdr,
  orbTexture,
  plumeGeometry,
  plumeMaterial,
  puffTexture,
  shieldMaterial,
  streakTexture,
  type Chunk,
  type Composer,
  type Puff,
} from "./galaxyEffects";
import { ROCK_RADIUS, stepGame, type Game, type GameEvent, type Input, type PowerKind } from "./galaxy";

export const POWER_COLORS: Record<PowerKind, string> = { spread: "#ff9a3c", rapid: "#ffe14d", shield: "#4fd8ff", repair: "#5dffa0" };
const POWER_LETTERS: Record<PowerKind, string> = { spread: "W", rapid: "R", shield: "S", repair: "+" };

const OVERSCAN = 0.96;
const EYE = new THREE.Vector3(0, 13, 10);
const LOOK = new THREE.Vector3(0, 0, -0.8);
const MAX_ROCKS = 40;
const MAX_DRONES = 16;
const MAX_SHOTS = 140;
const MAX_PARTICLES = 500;
const MAX_FLASHES = 24;
const MAX_PUFFS = 70;
const MAX_CHUNKS = 140;
const MAX_PLUMES = 40;
// Engine nozzle positions in model space (nose of the player points to -z, enemies face +z).
const PLAYER_NOZZLES: [number, number, number][] = [[-0.323, 0.019, 1.0], [0.323, 0.019, 1.0]];
const DRONE_NOZZLES: [number, number, number][] = [[-0.17, 0, -0.61], [0.17, 0, -0.61]];
const BOSS_NOZZLES: [number, number, number][] = [[-1.035, 0.023, -1.33], [-0.69, 0.046, -1.33], [-0.345, 0.023, -1.33], [0.345, 0.023, -1.33], [0.69, 0.046, -1.33], [1.035, 0.023, -1.33]];
const STARS = 260;

type Particle = { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; total: number; size: number; color: THREE.Color };
type Flash = { x: number; z: number; life: number; total: number; size: number; color: THREE.Color; ring: boolean };

function canvasTexture(size: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function glowTexture() {
  return canvasTexture(128, (ctx) => {
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.22, "rgba(255,255,255,0.75)");
    gradient.addColorStop(0.55, "rgba(255,255,255,0.18)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
  });
}

function ringTexture() {
  return canvasTexture(256, (ctx) => {
    const gradient = ctx.createRadialGradient(128, 128, 80, 128, 128, 126);
    gradient.addColorStop(0, "rgba(255,255,255,0)");
    gradient.addColorStop(0.75, "rgba(255,255,255,0.9)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 256, 256);
  });
}

function powerTexture(kind: PowerKind) {
  return canvasTexture(128, (ctx) => {
    ctx.beginPath();
    ctx.arc(64, 64, 54, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(8,12,28,0.88)";
    ctx.fill();
    ctx.lineWidth = 9;
    ctx.strokeStyle = POWER_COLORS[kind];
    ctx.stroke();
    ctx.fillStyle = POWER_COLORS[kind];
    ctx.font = "900 68px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(POWER_LETTERS[kind], 64, 68);
  });
}

/** Copies of a model that share geometry but own their materials, so each can flash when hit. */
function useCopies(model: THREE.Group | null, count: number) {
  return useMemo(() => {
    if (!model) return [];
    return Array.from({ length: count }, () => {
      const group = model.clone(true);
      const materials: { material: THREE.MeshStandardMaterial; emissive: THREE.Color; intensity: number }[] = [];
      group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const material = (mesh.material as THREE.MeshStandardMaterial).clone();
        mesh.material = material;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Keep enemy lamps and conduits crisp: bright enough to bloom without veiling the hull.
        material.emissiveIntensity *= 0.55;
        if (material.map) material.map.anisotropy = 8;
        materials.push({ material, emissive: material.emissive.clone(), intensity: material.emissiveIntensity });
      });
      group.visible = false;
      return { group, materials };
    });
  }, [model, count]);
}

type Copy = ReturnType<typeof useCopies>[number];

function setFlash(copy: Copy, on: boolean) {
  for (const { material, emissive, intensity } of copy.materials) {
    if (on) {
      // A hot tint rather than a white out, so the hull detail stays readable under fire.
      material.emissive.set("#ff8a6a");
      material.emissiveIntensity = 0.2;
    } else {
      material.emissive.copy(emissive);
      material.emissiveIntensity = intensity;
    }
  }
}


// A soft round star sprite so moving stars are crisp discs instead of squares.
function starSprite() {
  return canvasTexture(32, (ctx) => {
    const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.35, "rgba(220,235,255,0.7)");
    g.addColorStop(1, "rgba(180,210,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
  });
}

// The finished space backdrop is built once and reused, so opening Galaxy Blitz again (or after
// the home screen pre-warmed it) shows the full nebula on the first frame.
const spaceTextures = new Map<unknown, THREE.Texture>();
const spaceTexturePromises = new Map<unknown, Promise<THREE.Texture>>();
const spaceSource = () => (getGraphicsQuality() === "medium" ? mediumSpaceArt : spaceArt);

export function loadSpaceBackground(): Promise<THREE.Texture> {
  const source = spaceSource();
  let pending = spaceTexturePromises.get(source);
  if (!pending) {
    pending = (async () => {
      const asset = Asset.fromModule(source);
      await asset.downloadAsync();
      const loaded = await new THREE.TextureLoader().loadAsync(asset.localUri ?? asset.uri);
      loaded.colorSpace = THREE.SRGBColorSpace;
      spaceTextures.set(source, loaded);
      return loaded;
    })();
    spaceTexturePromises.set(source, pending);
    pending.catch(() => {
      spaceTexturePromises.delete(source);
    });
  }
  return pending;
}

function useSpaceBackground() {
  const scene = useThree((state) => state.scene);
  const size = useThree((state) => state.size);
  const { low, quality } = useGraphicsQuality();
  const [loaded, setTexture] = useState<THREE.Texture | null>(spaceTextures.get(spaceSource()) ?? null);
  const texture = low ? null : loaded;
  useEffect(() => {
    if (low) return;
    const ready = spaceTextures.get(spaceSource());
    if (ready) {
      setTexture(ready);
      return;
    }
    let cancelled = false;
    void loadSpaceBackground().then((result) => {
      if (!cancelled) setTexture(result);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [low, quality]);
  useEffect(() => {
    if (!texture) {
      scene.background = new THREE.Color("#05060f");
      return;
    }
    // Crop like "cover" so tall phone screens never squash the planet.
    const ratio = size.width / Math.max(1, size.height) / 1.6;
    // A little overscan leaves room for the backdrop to drift against the ship.
    texture.repeat.set(Math.min(1, ratio) * OVERSCAN, Math.min(1, 1 / ratio) * OVERSCAN);
    texture.offset.set((1 - texture.repeat.x) * 0.3, (1 - texture.repeat.y) / 2);
    scene.background = texture;
    scene.backgroundIntensity = 0.82;
  }, [scene, size, texture]);
  return texture;
}

/** Real time shadows from the key light and a bloom pass over everything brighter than white. */
function useCinematicRender() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const dpr = useThree((state) => state.viewport.dpr);
  const composer = useRef<Composer | null>(null);
  const { high } = useGraphicsQuality();
  useEffect(() => {
    if (!high) return;
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;
    composer.current = createComposer(gl, scene, camera);
    return () => {
      composer.current?.dispose();
      composer.current = null;
      gl.shadowMap.enabled = false;
      scene.backgroundIntensity = 1;
    };
  }, [gl, scene, camera, high]);
  useEffect(() => {
    composer.current?.setSize(size.width, size.height, Math.min(dpr, 1.75));
  }, [size, dpr, gl, scene, camera, high]);
  // A priority above zero hands rendering to us, after the scene has been updated.
  useFrame(() => {
    if (composer.current) composer.current.render();
    else gl.render(scene, camera);
  }, 1);
}

/**
 * Deep-space reflections for the PBR hulls, like Hyper Puck's neon studio: a dark space lit by a warm
 * key panel, a cobalt fill, a violet nebula bounce from below and two crisp white strip lights that
 * draw bright rim lines along bevelled armor edges and the glass canopy.
 */
function useEnvironment() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    let target: THREE.WebGLRenderTarget | null = null;
    try {
      const studio = new THREE.Scene();
      studio.background = new THREE.Color("#070a1c");
      const hdr = (color: string, strength: number) => new THREE.Color(color).multiplyScalar(strength);
      const panel = (color: string, strength: number, w: number, h: number, x: number, y: number, z: number) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: hdr(color, strength), side: THREE.DoubleSide }));
        mesh.position.set(x, y, z);
        mesh.lookAt(0, 0, 0);
        studio.add(mesh);
      };
      panel("#fff1dc", 3.2, 6, 4, -6, 8, 4);
      panel("#3f6dff", 2.2, 2, 10, 9, 3, -2);
      panel("#8a4dff", 1.1, 10, 6, 0, -8, -2);
      panel("#22c8ff", 1.4, 8, 1.2, 0, 2, -10);
      panel("#ffffff", 6, 0.6, 9, -3, 9, -4);
      panel("#dce8ff", 4.5, 0.5, 9, 4, 8, 5);
      panel("#ff7a3c", 0.6, 3, 3, 7, -2, 7);
      const pmrem = new THREE.PMREMGenerator(gl);
      target = pmrem.fromScene(studio, 0.03);
      pmrem.dispose();
      scene.environment = target.texture;
      scene.environmentIntensity = 1.05;
    } catch {
      // Without float render targets the ships are simply lit by the scene lights.
    }
    return () => {
      scene.environment = null;
      target?.dispose();
    };
  }, [gl, scene]);
}

export function GalaxyWorld({
  game,
  input,
  paused,
  onEvents,
}: {
  game: Game;
  input: Input;
  paused: boolean;
  onEvents: (events: GameEvent[]) => void;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const gl = useThree((state) => state.gl);
  const size = useThree((state) => state.size);
  const backdrop = useSpaceBackground();
  useEnvironment();
  useCinematicRender();

  const player = useModel(playerModel);
  const droneSource = useModel(droneModel);
  const bossSource = useModel(bossModel);
  const rockSource = useModel(asteroidsModel);
  const drones = useCopies(droneSource, MAX_DRONES);
  const bossCopies = useCopies(bossSource, 1);

  const rockGeometries = useMemo(() => {
    if (!rockSource) return null;
    const found: THREE.Mesh[] = [];
    rockSource.traverse((object) => {
      if ((object as THREE.Mesh).isMesh) found.push(object as THREE.Mesh);
    });
    return found.map((mesh) => ({ geometry: mesh.geometry, material: mesh.material as THREE.Material }));
  }, [rockSource]);

  // The hero ship casts and receives shadows; its lamps and thrusters are pushed into bloom range.
  useEffect(() => {
    const boost = (root: THREE.Object3D | null) => {
      root?.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const material = mesh.material as THREE.MeshStandardMaterial;
        if (material.map) material.map.anisotropy = 8;
      });
    };
    boost(player);
  }, [player]);
  useEffect(() => {
    rockGeometries?.forEach(({ material }) => {
      const rockMaterial = material as THREE.MeshStandardMaterial;
      if (rockMaterial.map) rockMaterial.map.anisotropy = 8;
    });
  }, [rockGeometries]);

  const textures = useMemo(
    () => ({
      bolt: boltTexture(),
      orb: orbTexture(),
      puff: puffTexture(),
      streak: streakTexture(),
      glow: glowTexture(),
      ring: ringTexture(),
      powers: { spread: powerTexture("spread"), rapid: powerTexture("rapid"), shield: powerTexture("shield"), repair: powerTexture("repair") },
    }),
    [],
  );

  const shipRef = useRef<THREE.Group>(null);
  const shieldRef = useRef<THREE.Mesh>(null);
  const shield = useMemo(() => shieldMaterial(), []);
  const shieldHit = useRef({ age: 9, breaking: 0, on: false });
  const plumeGeo = useMemo(() => plumeGeometry(), []);
  const bluePlume = useMemo(() => plumeMaterial(hdr("#e8fbff", 3.2), hdr("#1466ff", 2.2)), []);
  const redPlume = useMemo(() => plumeMaterial(hdr("#ffd9f6", 2.6), hdr("#d0109a", 1.6)), []);
  const bossPlume = useMemo(() => plumeMaterial(hdr("#fff0c8", 2.6), hdr("#ff3b18", 1.6)), []);
  const bluePlumes = useRef<THREE.InstancedMesh>(null);
  const redPlumes = useRef<THREE.InstancedMesh>(null);
  const bossPlumes = useRef<THREE.InstancedMesh>(null);
  const puffRefs = useRef<(THREE.Sprite | null)[]>([]);
  const puffs = useRef<Puff[]>([]);
  const chunkMesh = useRef<THREE.InstancedMesh>(null);
  const chunks = useRef<Chunk[]>([]);
  const lightRefs = useRef<(THREE.PointLight | null)[]>([]);
  const lightNext = useRef(0);
  const muzzleRefs = useRef<(THREE.Sprite | null)[]>([]);
  const muzzle = useRef({ age: 9, newest: 0 });
  const strobes = useRef<(THREE.Sprite | null)[]>([]);
  const quad = useMemo(() => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), []);
  const ship3 = useMemo(() => new THREE.Vector3(), []);
  const flames = useRef<(THREE.Sprite | null)[]>([]);
  const rockRefs = useRef<(THREE.InstancedMesh | null)[]>([]);
  const shotCores = useRef<THREE.InstancedMesh>(null);
  const shotGlows = useRef<THREE.InstancedMesh>(null);
  const enemyCores = useRef<THREE.InstancedMesh>(null);
  const enemyGlows = useRef<THREE.InstancedMesh>(null);
  const particleMesh = useRef<THREE.InstancedMesh>(null);
  const flashRefs = useRef<(THREE.Mesh | null)[]>([]);
  const powerRefs = useRef<(THREE.Sprite | null)[]>([]);
  const starRef = useRef<THREE.Points>(null);
  const farStarRef = useRef<THREE.Points>(null);
  const nearStarRef = useRef<THREE.Points>(null);
  const starMap = useMemo(() => starSprite(), []);
  const particles = useRef<Particle[]>([]);
  const flashes = useRef<Flash[]>([]);
  const shake = useRef(0);
  const clock = useRef(0);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tint = useMemo(() => new THREE.Color(), []);

  const stars = useMemo(() => {
    const positions = new Float32Array(STARS * 3);
    for (let i = 0; i < STARS; i += 1) {
      positions[i * 3] = (Math.random() - 0.5) * 44;
      positions[i * 3 + 1] = -2 - Math.random() * 7;
      positions[i * 3 + 2] = -24 + Math.random() * 34;
    }
    return positions;
  }, []);
  const farStars = useMemo(() => {
    const positions = new Float32Array(420 * 3);
    for (let i = 0; i < 420; i += 1) {
      positions[i * 3] = (Math.random() - 0.5) * 60;
      positions[i * 3 + 1] = -9 - Math.random() * 3;
      positions[i * 3 + 2] = -30 + Math.random() * 44;
    }
    return positions;
  }, []);
  const nearStars = useMemo(() => {
    const positions = new Float32Array(70 * 3);
    for (let i = 0; i < 70; i += 1) {
      positions[i * 3] = (Math.random() - 0.5) * 40;
      positions[i * 3 + 1] = -1.2 - Math.random() * 1.2;
      positions[i * 3 + 2] = -24 + Math.random() * 34;
    }
    return positions;
  }, []);

  // Fit the whole flight area into any shape of screen.
  useEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    camera.fov = (2 * Math.atan(Math.max(Math.tan((21 * Math.PI) / 180), 0.6 / aspect)) * 180) / Math.PI;
    camera.position.copy(EYE);
    camera.lookAt(LOOK);
    camera.updateProjectionMatrix();
  }, [camera, size]);

  // Mouse and touch steering: find the point of the flight plane under the pointer.
  useEffect(() => {
    const element = gl.domElement as HTMLCanvasElement | undefined;
    if (!element?.addEventListener) return;
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const aim = (event: PointerEvent) => {
      const bounds = element.getBoundingClientRect();
      const point = new THREE.Vector2(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      raycaster.setFromCamera(point, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      // Keep the ship above a fingertip so it stays in view.
      input.target = { x: hit.x, z: hit.z - (event.pointerType === "touch" ? 1.8 : 0) };
    };
    const down = (event: PointerEvent) => {
      event.preventDefault();
      aim(event);
      input.firing = true;
    };
    const up = () => {
      input.firing = false;
    };
    element.style.touchAction = "none";
    element.addEventListener("pointermove", aim);
    element.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      element.removeEventListener("pointermove", aim);
      element.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [camera, gl, input]);

  function burst(x: number, z: number, count: number, speed: number, size: number, life: number, colors: string[]) {
    for (let i = 0; i < count && particles.current.length < MAX_PARTICLES; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const lift = (Math.random() - 0.3) * speed * 0.7;
      const pace = speed * (0.25 + Math.random() * 0.75);
      const total = life * (0.5 + Math.random() * 0.7);
      particles.current.push({ x, y: 0, z, vx: Math.cos(angle) * pace, vy: lift, vz: Math.sin(angle) * pace, life: total, total, size: size * (0.5 + Math.random()), color: new THREE.Color(colors[Math.floor(Math.random() * colors.length)]) });
    }
  }

  function flash(x: number, z: number, size: number, life: number, color: string, ring = false) {
    if (flashes.current.length >= MAX_FLASHES) flashes.current.shift();
    flashes.current.push({ x, z, size, life, total: life, color: new THREE.Color(color), ring });
  }

  function fireball(x: number, z: number, size: number, colors: string[]) {
    for (let i = 0; i < 3 + size * 2.6 && puffs.current.length < MAX_PUFFS; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const pace = Math.random() * size * 1.5;
      const smoke = i % 4 === 3;
      const total = (smoke ? 1.1 : 0.45) * (0.7 + Math.random() * 0.6) * (0.7 + size * 0.3);
      puffs.current.push({ x: x + Math.cos(angle) * size * 0.25, y: smoke ? -0.2 : 0.2, z: z + Math.sin(angle) * size * 0.25, vx: Math.cos(angle) * pace, vy: 0, vz: Math.sin(angle) * pace, life: total, total, size: size * (0.8 + Math.random() * 0.8), spin: (Math.random() - 0.5) * 2.4, smoke, color: new THREE.Color(colors[Math.floor(Math.random() * colors.length)]) });
    }
  }

  function debris(x: number, z: number, count: number, size: number, color: string) {
    for (let i = 0; i < count && chunks.current.length < MAX_CHUNKS; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const pace = 2 + Math.random() * 5;
      const total = 0.6 + Math.random() * 0.8;
      chunks.current.push({ x, y: 0, z, vx: Math.cos(angle) * pace, vy: (Math.random() - 0.3) * 3, vz: Math.sin(angle) * pace, life: total, total, size: size * (0.3 + Math.random() * 0.9), spin: 3 + Math.random() * 9, color: new THREE.Color(color) });
    }
  }

  function glowLight(x: number, z: number, color: string, power: number) {
    const light = lightRefs.current[lightNext.current++ % 3];
    if (!light) return;
    light.position.set(x, 1.4, z);
    light.color.set(color);
    light.intensity = power;
  }

  function react(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "explode") {
        const palette = event.color === "magenta" ? ["#ff4fd8", "#ff8ae8", "#ffd1f6", "#ff6a3d"] : ["#ffcf5a", "#ff8a2a", "#ff4d1c", "#fff2c4"];
        burst(event.x, event.z, Math.round(16 + event.size * 16), 4 + event.size * 3, 0.1, 0.75, palette);
        if (event.color === "rock") {
          debris(event.x, event.z, Math.round(8 + event.size * 10), 0.1 + event.size * 0.07, "#8d735e");
          fireball(event.x, event.z, event.size, ["#ffb469", "#e8834a", "#c9a488"]);
        } else {
          debris(event.x, event.z, Math.round(10 + event.size * 8), 0.09 + event.size * 0.05, event.color === "magenta" ? "#8c2440" : "#8a8f9c");
          fireball(event.x, event.z, event.size, event.color === "magenta" ? ["#ff7ae0", "#d438ff", "#ff9a5a"] : ["#ffd37a", "#ff8a2a", "#ff4d1c"]);
        }
        glowLight(event.x, event.z, event.color === "magenta" ? "#ff5ad0" : "#ff9a3a", 5 + event.size * 7);
        flash(event.x, event.z, event.size * 3.4, 0.32, event.color === "magenta" ? "#ff5ad0" : "#ff9a3a");
        flash(event.x, event.z, event.size * 4.4, 0.45, event.color === "magenta" ? "#ff9ae6" : "#ffd08a", true);
        if (event.size > 1.1) shake.current = Math.max(shake.current, event.size * 0.12);
      } else if (event.type === "spark") {
        burst(event.x, event.z, 7, 6, 0.06, 0.25, ["#9ff0ff", "#ffffff"]);
        flash(event.x, event.z, 0.9, 0.12, "#8fe8ff");
        // The rules report a shield absorbing a hit as a spark on the ship itself.
        if (event.x === game.ship.x && event.z === game.ship.z) {
          shieldHit.current.age = 0;
          shieldHit.current.breaking = 0.7;
          glowLight(event.x, event.z, "#48d4ff", 30);
        }
      } else if (event.type === "damage") {
        burst(event.x, event.z, 30, 7, 0.1, 0.6, ["#ff5a3c", "#ffd27a", "#ffffff"]);
        flash(event.x, event.z, 4, 0.4, "#ff4030");
        debris(event.x, event.z, 14, 0.09, "#9aa0ae");
        fireball(event.x, event.z, 0.9, ["#ffd37a", "#ff6a2a"]);
        glowLight(event.x, event.z, "#ff5030", 30);
        shake.current = 0.45;
      } else if (event.type === "pickup") {
        flash(event.x, event.z, 3.6, 0.5, POWER_COLORS[event.kind], true);
        burst(event.x, event.z, 14, 4, 0.08, 0.5, [POWER_COLORS[event.kind], "#ffffff"]);
      }
    }
  }

  useFrame((_, delta) => {
    const dt = Math.min(delta, 1 / 20);
    // Never advance the simulation against an invisible mothership.
    const waitingForBoss = !bossSource && (game.boss !== null || game.queue[0] === "boss");
    if (!paused && !waitingForBoss) {
      clock.current += dt;
      stepGame(game, dt, input);
      if (game.events.length) {
        const events = game.events.splice(0);
        react(events);
        onEvents(events);
      }
    }
    const t = clock.current;
    const step = paused || waitingForBoss ? 0 : dt;

    shake.current = Math.max(0, shake.current - step * 1.1);
    camera.position.set(EYE.x + Math.sin(t * 61) * shake.current * 0.5, EYE.y + Math.cos(t * 47) * shake.current * 0.35, EYE.z);

    const starPoints = starRef.current;
    if (starPoints) {
      const positions = starPoints.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < STARS; i += 1) {
        // Nearer stars pass faster, which gives the flight its depth.
        let z = positions.getZ(i) + step * (10 + positions.getY(i)) * 0.9;
        if (z > 10) z -= 34;
        positions.setZ(i, z);
      }
      positions.needsUpdate = true;
    }
    const drift = (ref: { current: THREE.Points | null }, speed: number, span: number, limit: number) => {
      const points = ref.current;
      if (!points) return;
      const positions = points.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < positions.count; i += 1) {
        let z = positions.getZ(i) + step * speed;
        if (z > limit) z -= span;
        positions.setZ(i, z);
      }
      positions.needsUpdate = true;
    };
    drift(farStarRef, 1.6, 44, 14);
    drift(nearStarRef, 16, 34, 10);

    const ship = shipRef.current;
    if (ship) {
      ship.visible = game.phase !== "over" && !(game.ship.safe > 0 && Math.floor(game.ship.safe * 14) % 2 === 0);
      ship.position.set(game.ship.x, Math.sin(t * 2.4) * 0.06, game.ship.z);
      ship.rotation.set(0, -game.ship.bank * 0.12, -game.ship.bank * 0.55);
    }
    flames.current.forEach((flame, index) => {
      if (!flame) return;
      const flicker = 1 + Math.sin(t * 40 + index * 2) * 0.16;
      flame.scale.set(0.34 * flicker, 0.34 * flicker, 1);
    });
    bluePlume.uniforms.time.value = redPlume.uniforms.time.value = bossPlume.uniforms.time.value = t;
    // Instanced exhaust cones, placed from each ship's position and attitude.
    const exhaust = (mesh: THREE.InstancedMesh | null, count: number, owner: THREE.Object3D, nozzles: [number, number, number][], scale: number, forward: number, radius: number, length: number) => {
      if (!mesh) return count;
      owner.updateMatrix();
      for (const [nx, ny, nz] of nozzles) {
        if (count >= MAX_PLUMES) break;
        dummy.position.set(nx, ny, nz).multiplyScalar(scale).applyQuaternion(owner.quaternion).add(owner.position);
        dummy.quaternion.copy(owner.quaternion);
        if (forward < 0) dummy.rotateY(Math.PI);
        dummy.scale.set(radius, radius, length * (0.92 + Math.sin(t * 31 + count * 1.7) * 0.08));
        dummy.updateMatrix();
        mesh.setMatrixAt(count++, dummy.matrix);
      }
      return count;
    };
    const finish = (mesh: THREE.InstancedMesh | null, count: number) => {
      if (!mesh) return;
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    };
    const surge = input.firing ? 1.08 : 1;
    finish(bluePlumes.current, ship && ship.visible ? exhaust(bluePlumes.current, 0, ship, PLAYER_NOZZLES, 0.95, 1, 0.092, 1.3 * surge) : 0);

    // Navigation strobes: double flashes on the wingtips, a slow beacon on the tail.
    strobes.current.forEach((sprite, index) => {
      if (!sprite) return;
      const beat = (t * 0.85 + (index === 2 ? 0.5 : 0)) % 1;
      const on = beat < 0.07 || (beat > 0.14 && beat < 0.21);
      sprite.material.opacity = on ? 1 : 0.16;
      sprite.scale.setScalar(on ? 0.42 : 0.17);
    });

    // Muzzle flashes whenever a new volley leaves the cannons.
    const newest = game.shots.length ? game.shots[game.shots.length - 1].id : 0;
    if (newest > muzzle.current.newest) muzzle.current.age = 0;
    muzzle.current.newest = newest;
    muzzle.current.age += step;
    muzzleRefs.current.forEach((sprite, index) => {
      if (!sprite || !ship) return;
      const live = muzzle.current.age < 0.07 && ship.visible;
      sprite.visible = live;
      if (!live) return;
      sprite.position.set(index ? 1.083 : -1.083, -0.085, -0.2).applyQuaternion(ship.quaternion).add(ship.position);
      sprite.scale.setScalar(0.85 * (1 - muzzle.current.age / 0.09));
    });

    const bubble = shieldRef.current;
    if (bubble) {
      const state = shieldHit.current;
      const active = game.power.shield > 0 && game.phase === "playing";
      if (active && !state.on) state.age = 0;
      state.on = active;
      state.age += step;
      state.breaking = Math.max(0, state.breaking - step);
      bubble.visible = active || state.breaking > 0;
      ship3.set(game.ship.x, 0, game.ship.z);
      bubble.position.copy(ship3);
      const burstScale = !active && state.breaking > 0 ? 1 + (0.7 - state.breaking) * 0.8 : 1;
      bubble.scale.set(1.5 * burstScale, 0.95 * burstScale, 1.45 * burstScale);
      shield.uniforms.time.value = t;
      shield.uniforms.hit.value = Math.min(1, state.age / 0.55);
      // The last three seconds flicker as a warning.
      const failing = active && game.power.shield < 3 ? 0.55 + 0.45 * Math.sign(Math.sin(t * 18)) : 1;
      shield.uniforms.fade.value = active ? failing : state.breaking / 0.7;
    }

    rockGeometries?.forEach((_, variant) => {
      const mesh = rockRefs.current[variant];
      if (!mesh) return;
      let count = 0;
      for (const rock of game.rocks) {
        if (rock.variant !== variant || count >= MAX_ROCKS) continue;
        dummy.position.set(rock.x, 0, rock.z);
        dummy.rotation.set(t * rock.spin * 0.7 + rock.id, t * rock.spin + rock.id * 2, rock.id);
        dummy.scale.setScalar(ROCK_RADIUS[rock.size]);
        dummy.updateMatrix();
        mesh.setMatrixAt(count, dummy.matrix);
        mesh.setColorAt(count, tint.setScalar(rock.flash > 0 ? 3.2 : 1));
        count += 1;
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });

    drones.forEach((copy, index) => {
      const drone = game.drones[index];
      copy.group.visible = Boolean(drone);
      if (!drone) return;
      copy.group.position.set(drone.x, 0, drone.z);
      copy.group.rotation.set(0.1, Math.sin(drone.age * 1.3) * 0.18, -Math.cos(drone.age * 1.3) * 0.4);
      setFlash(copy, drone.flash > 0);
    });
    const bossCopy = bossCopies[0];
    if (bossCopy) {
      const boss = game.boss;
      bossCopy.group.visible = Boolean(boss);
      if (boss) {
        bossCopy.group.position.set(boss.x, -0.2 + Math.sin(boss.age * 1.7) * 0.12, boss.z);
        bossCopy.group.rotation.set(0.14, 0, -Math.cos(boss.age * 0.5) * 0.12);
        setFlash(bossCopy, boss.flash > 0);
      }
    }

    let red = 0;
    drones.forEach((copy) => {
      if (copy.group.visible) red = exhaust(redPlumes.current, red, copy.group, DRONE_NOZZLES, 1, -1, 0.062, 0.7);
    });
    finish(redPlumes.current, red);
    finish(bossPlumes.current, bossCopy && bossCopy.group.visible ? exhaust(bossPlumes.current, 0, bossCopy.group, BOSS_NOZZLES, 1.0, -1, 0.11, 1.0) : 0);

    const drawShots = (list: Game["shots"], core: THREE.InstancedMesh | null, glow: THREE.InstancedMesh | null, long: boolean) => {
      if (!core || !glow) return;
      const count = Math.min(list.length, MAX_SHOTS);
      for (let i = 0; i < count; i += 1) {
        const shot = list[i];
        dummy.position.set(shot.x, 0, shot.z);
        dummy.rotation.set(0, Math.atan2(shot.vx, shot.vz), 0);
        const pulse = long ? 1 : 1 + Math.sin(t * 18 + shot.id) * 0.18;
        dummy.scale.set(pulse, 1, long ? 1 : pulse);
        if (long) dummy.scale.set(0.12, 1, 1.15);
        dummy.updateMatrix();
        core.setMatrixAt(i, dummy.matrix);
        if (long) dummy.scale.set(0.42, 1, 1.45);
        else {
          dummy.rotation.y = t * 5 + shot.id;
          dummy.scale.setScalar(0.92 * pulse);
        }
        dummy.updateMatrix();
        glow.setMatrixAt(i, dummy.matrix);
      }
      core.count = glow.count = count;
      core.instanceMatrix.needsUpdate = glow.instanceMatrix.needsUpdate = true;
    };
    drawShots(game.shots, shotCores.current, shotGlows.current, true);
    drawShots(game.enemyShots, enemyCores.current, enemyGlows.current, false);

    const sparks = particleMesh.current;
    if (sparks) {
      particles.current = particles.current.filter((p) => (p.life -= step) > 0);
      particles.current.forEach((p, i) => {
        p.x += p.vx * step;
        p.y += p.vy * step;
        p.z += p.vz * step;
        p.vx *= 1 - step * 2;
        p.vz *= 1 - step * 2;
        const age = p.life / p.total;
        dummy.position.set(p.x, p.y, p.z);
        const speed = Math.hypot(p.vx, p.vz);
        dummy.rotation.set(0, Math.atan2(p.vx, p.vz), 0);
        dummy.scale.set(p.size * (0.8 + age), 1, p.size * (1.2 + speed * 1.3) * (0.5 + age * 0.5));
        dummy.updateMatrix();
        sparks.setMatrixAt(i, dummy.matrix);
        sparks.setColorAt(i, tint.copy(p.color).multiplyScalar(Math.min(2.6, age * 4)));
      });
      sparks.count = particles.current.length;
      sparks.instanceMatrix.needsUpdate = true;
      if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true;
    }

    flashes.current = flashes.current.filter((f) => (f.life -= step) > 0);
    flashRefs.current.forEach((mesh, i) => {
      if (!mesh) return;
      const f = flashes.current[i];
      mesh.visible = Boolean(f);
      if (!f) return;
      const age = 1 - f.life / f.total;
      const material = mesh.material as THREE.MeshBasicMaterial;
      const map = f.ring ? textures.ring : textures.glow;
      if (material.map !== map) {
        material.map = map;
        material.needsUpdate = true;
      }
      material.color.copy(f.color);
      material.opacity = (1 - age) * (f.ring ? 0.6 : 0.42);
      mesh.position.set(f.x, 0.3, f.z);
      mesh.scale.setScalar(f.size * (f.ring ? 0.25 + age : 0.6 + age * 0.6));
    });

    puffs.current = puffs.current.filter((p) => (p.life -= step) > 0);
    puffRefs.current.forEach((sprite, i) => {
      if (!sprite) return;
      const p = puffs.current[i];
      sprite.visible = Boolean(p);
      if (!p) return;
      const age = 1 - p.life / p.total;
      p.x += p.vx * step;
      p.z += p.vz * step;
      p.vx *= 1 - step * 3;
      p.vz *= 1 - step * 3;
      const material = sprite.material;
      const blending = p.smoke ? THREE.NormalBlending : THREE.AdditiveBlending;
      if (material.blending !== blending) material.blending = blending;
      if (p.smoke) {
        material.color.set("#1a1420").lerp(tint.copy(p.color), 0.12);
        material.opacity = Math.sin(Math.PI * Math.min(1, age * 1.15)) * 0.5;
      } else {
        // White hot, then the blast color, then embers.
        material.color.copy(p.color).lerp(tint.setRGB(1, 1, 1), Math.max(0, 0.5 - age * 3)).multiplyScalar(Math.max(0.15, 1.15 * (1 - age)));
        material.opacity = Math.min(1, (1 - age) * 1.5);
      }
      material.rotation = i + age * p.spin;
      sprite.position.set(p.x, p.y, p.z);
      sprite.scale.setScalar(p.size * (0.7 + age * (p.smoke ? 2 : 1.3)));
    });

    const rubble = chunkMesh.current;
    if (rubble) {
      chunks.current = chunks.current.filter((c) => (c.life -= step) > 0);
      chunks.current.forEach((c, i) => {
        c.x += c.vx * step;
        c.y += c.vy * step;
        c.z += c.vz * step;
        c.vy -= step * 2;
        dummy.position.set(c.x, c.y, c.z);
        dummy.rotation.set(c.life * c.spin, c.life * c.spin * 0.7 + i, i);
        const shrink = Math.min(1, (c.life / c.total) * 2.2);
        dummy.scale.set(c.size * shrink, c.size * shrink * 0.55, c.size * shrink * 0.8);
        dummy.updateMatrix();
        rubble.setMatrixAt(i, dummy.matrix);
        rubble.setColorAt(i, c.color);
      });
      rubble.count = chunks.current.length;
      rubble.instanceMatrix.needsUpdate = true;
      if (rubble.instanceColor) rubble.instanceColor.needsUpdate = true;
    }

    for (const light of lightRefs.current) if (light) light.intensity *= Math.max(0, 1 - step * 6);

    if (backdrop) {
      const room = Math.max(0, 1 - backdrop.repeat.x);
      const rise = Math.max(0, 1 - backdrop.repeat.y);
      backdrop.offset.set(
        THREE.MathUtils.clamp(room * 0.3 + game.ship.x * 0.0022, 0, room),
        THREE.MathUtils.clamp(rise * 0.5 - (game.ship.z - 1.5) * 0.004, 0, rise),
      );
    }

    powerRefs.current.forEach((sprite, i) => {
      if (!sprite) return;
      const power = game.powers[i];
      sprite.visible = Boolean(power);
      if (!power) return;
      const material = sprite.material;
      if (material.map !== textures.powers[power.kind]) {
        material.map = textures.powers[power.kind];
        material.needsUpdate = true;
      }
      sprite.position.set(power.x, 0.2, power.z);
      sprite.scale.setScalar(1.15 + Math.sin(power.age * 7) * 0.1);
    });
  });

  const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false } as const;

  return (
    <group>
      <hemisphereLight args={["#9db8ff", "#2a1030", 0.5]} />
      <directionalLight
        position={[-7, 10, 4]}
        intensity={3.1}
        color="#ffead0"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-11}
        shadow-camera-right={11}
        shadow-camera-top={11}
        shadow-camera-bottom={-11}
        shadow-camera-near={2}
        shadow-camera-far={28}
        shadow-bias={-0.0006}
        shadow-normalBias={0.025}
      />
      <directionalLight position={[8, 3, -6]} intensity={2.1} color="#5f7dff" />
      {/* Low rim light from the far edge of the flight plane, catching hull silhouettes and rock facets. */}
      <directionalLight position={[2, 1.2, -12]} intensity={2.0} color="#7fd8ff" />
      {[0, 1, 2].map((index) => (
        <pointLight key={index} ref={(node) => { lightRefs.current[index] = node; }} intensity={0} distance={9} decay={1.7} />
      ))}

      <points ref={starRef} userData={{ lowKeep: true }} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[stars, 3]} />
        </bufferGeometry>
        <pointsMaterial map={starMap ?? undefined} color="#cfe0ff" size={0.16} sizeAttenuation transparent opacity={0.9} depthWrite={false} />
      </points>
      <points ref={farStarRef} userData={{ lowKeep: true }} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[farStars, 3]} />
        </bufferGeometry>
        <pointsMaterial map={starMap ?? undefined} color="#9fb4e8" size={0.07} sizeAttenuation transparent opacity={0.6} depthWrite={false} />
      </points>
      <points ref={nearStarRef} userData={{ lowKeep: true }} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[nearStars, 3]} />
        </bufferGeometry>
        <pointsMaterial map={starMap ?? undefined} color="#ffffff" size={0.26} sizeAttenuation transparent opacity={0.75} depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>

      <group ref={shipRef}>
        {player ? <primitive object={player} scale={0.95} /> : null}
        {[-0.323, 0.323].map((x, index) => (
          <sprite key={x} ref={(node) => { flames.current[index] = node; }} position={[x, 0.02, 1.04]}>
            <spriteMaterial map={textures.glow ?? undefined} color={hdr("#3f9bff", 1.1)} {...additive} />
          </sprite>
        ))}
        {([[-1.13, -0.02, 0.62, "#ff2a3c"], [1.13, -0.02, 0.62, "#2cff7a"], [0, 0.4, 0.97, "#ffffff"]] as const).map(([x, y, z, color], index) => (
          <sprite key={index} ref={(node) => { strobes.current[index] = node; }} position={[x, y, z]}>
            <spriteMaterial map={textures.glow ?? undefined} color={hdr(color, 2.6)} {...additive} />
          </sprite>
        ))}
      </group>
      {[0, 1].map((index) => (
        <sprite key={index} ref={(node) => { muzzleRefs.current[index] = node; }} visible={false}>
          <spriteMaterial map={textures.glow ?? undefined} color={hdr("#9ff2ff", 2.8)} {...additive} />
        </sprite>
      ))}
      <mesh ref={shieldRef} visible={false} material={shield} renderOrder={6}>
        <sphereGeometry args={[1, 48, 32]} />
      </mesh>
      <instancedMesh ref={bluePlumes} args={[plumeGeo, bluePlume, MAX_PLUMES]} count={0} frustumCulled={false} />
      <instancedMesh ref={redPlumes} args={[plumeGeo, redPlume, MAX_PLUMES]} count={0} frustumCulled={false} />
      <instancedMesh ref={bossPlumes} args={[plumeGeo, bossPlume, MAX_PLUMES]} count={0} frustumCulled={false} />

      {rockGeometries?.map((rock, variant) => (
        <instancedMesh
          key={variant}
          ref={(node) => { rockRefs.current[variant] = node; }}
          args={[rock.geometry, rock.material, MAX_ROCKS]}
          count={0}
          frustumCulled={false}
          castShadow
          receiveShadow
        />
      ))}
      {drones.map((copy, index) => <primitive key={index} object={copy.group} />)}
      {bossCopies.map((copy, index) => <primitive key={index} object={copy.group} scale={1.15} />)}

      <instancedMesh ref={shotCores} args={[quad, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <meshBasicMaterial map={textures.bolt ?? undefined} color={hdr("#d8fbff", 3)} {...additive} side={THREE.DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={shotGlows} args={[quad, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <meshBasicMaterial map={textures.bolt ?? undefined} color={hdr("#0c9cff", 1.5)} {...additive} side={THREE.DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={enemyCores} args={[undefined, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <sphereGeometry args={[0.11, 14, 10]} />
        <meshBasicMaterial color={hdr("#ffd0de", 2.4)} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={enemyGlows} args={[quad, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <meshBasicMaterial map={textures.orb ?? undefined} color={hdr("#ff1f5e", 2)} {...additive} side={THREE.DoubleSide} />
      </instancedMesh>

      <instancedMesh ref={particleMesh} args={[quad, undefined, MAX_PARTICLES]} count={0} frustumCulled={false}>
        <meshBasicMaterial map={textures.streak ?? undefined} {...additive} side={THREE.DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={chunkMesh} args={[undefined, undefined, MAX_CHUNKS]} count={0} frustumCulled={false} castShadow>
        <icosahedronGeometry args={[1, 0]} />
        <meshStandardMaterial roughness={0.45} metalness={0.55} flatShading />
      </instancedMesh>
      {Array.from({ length: MAX_PUFFS }, (_, index) => (
        <sprite key={index} ref={(node) => { puffRefs.current[index] = node; }} visible={false} renderOrder={5}>
          <spriteMaterial map={textures.puff ?? undefined} {...additive} />
        </sprite>
      ))}
      {Array.from({ length: MAX_FLASHES }, (_, index) => (
        <mesh key={index} ref={(node) => { flashRefs.current[index] = node; }} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={4}>
          <planeGeometry args={[1, 1]} />
          <meshBasicMaterial {...additive} />
        </mesh>
      ))}
      {Array.from({ length: 6 }, (_, index) => (
        <sprite key={index} ref={(node) => { powerRefs.current[index] = node; }} visible={false} renderOrder={7}>
          <spriteMaterial transparent depthWrite={false} toneMapped={false} />
        </sprite>
      ))}
    </group>
  );
}
