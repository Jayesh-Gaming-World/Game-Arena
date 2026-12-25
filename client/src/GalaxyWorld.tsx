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
import { useModel } from "./ArenaLights";
import { ROCK_RADIUS, stepGame, type Game, type GameEvent, type Input, type PowerKind } from "./galaxy";

export const POWER_COLORS: Record<PowerKind, string> = { spread: "#ff9a3c", rapid: "#ffe14d", shield: "#4fd8ff", repair: "#5dffa0" };
const POWER_LETTERS: Record<PowerKind, string> = { spread: "W", rapid: "R", shield: "S", repair: "+" };

const EYE = new THREE.Vector3(0, 13, 10);
const LOOK = new THREE.Vector3(0, 0, -0.8);
const MAX_ROCKS = 40;
const MAX_DRONES = 16;
const MAX_SHOTS = 140;
const MAX_PARTICLES = 500;
const MAX_FLASHES = 24;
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
      material.emissive.set("#ffffff");
      material.emissiveIntensity = 0.55;
    } else {
      material.emissive.copy(emissive);
      material.emissiveIntensity = intensity;
    }
  }
}


// Layered deep-space backdrop: the painted planet and nebula, plus extra drifting nebula light,
// a faint galactic dust band and two depths of crisp stars, drawn once into a canvas texture.
function enrichSpace(image: CanvasImageSource, width: number, height: number): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0, width, height);
  let seed = 11;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const clouds: [number, number, number, string][] = [
    [0.36, 0.42, 0.42, "rgba(150, 60, 220, 0.20)"],
    [0.62, 0.62, 0.34, "rgba(30, 170, 190, 0.16)"],
    [0.2, 0.7, 0.3, "rgba(70, 90, 230, 0.14)"],
    [0.78, 0.28, 0.3, "rgba(220, 70, 150, 0.10)"],
    [0.5, 0.2, 0.36, "rgba(90, 50, 200, 0.14)"],
  ];
  for (const [cx, cy, cr, color] of clouds) {
    const x = cx * width;
    const y = cy * height;
    const r = cr * width;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // wispy filaments
  for (let i = 0; i < 70; i += 1) {
    const x = rnd() * width;
    const y = rnd() * height;
    const r = 20 + rnd() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const hue = rnd();
    g.addColorStop(0, hue < 0.5 ? "rgba(170, 110, 255, 0.07)" : "rgba(80, 200, 230, 0.06)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rnd() * Math.PI);
    ctx.scale(1, 0.35 + rnd() * 0.3);
    ctx.translate(-x, -y);
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }
  ctx.restore();
  // distant star dust: many tiny stars, a few brighter with soft halos
  for (let i = 0; i < 900; i += 1) {
    const x = rnd() * width;
    const y = rnd() * height;
    const a = 0.25 + rnd() * 0.6;
    const s = rnd() < 0.85 ? 1 : 1.6;
    ctx.fillStyle = rnd() < 0.2 ? "rgba(190, 215, 255, " + a + ")" : "rgba(255, 250, 240, " + a + ")";
    ctx.fillRect(x, y, s, s);
  }
  for (let i = 0; i < 26; i += 1) {
    const x = rnd() * width;
    const y = rnd() * height;
    const r = 3 + rnd() * 5;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(255, 255, 255, 0.95)");
    g.addColorStop(0.25, "rgba(200, 220, 255, 0.45)");
    g.addColorStop(1, "rgba(160, 190, 255, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillRect(x - r * 1.6, y - 0.5, r * 3.2, 1);
    ctx.fillRect(x - 0.5, y - r * 1.6, 1, r * 3.2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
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
let spaceTexture: THREE.Texture | null = null;
let spaceTexturePromise: Promise<THREE.Texture> | null = null;

export function loadSpaceBackground(): Promise<THREE.Texture> {
  if (!spaceTexturePromise) {
    spaceTexturePromise = (async () => {
      const asset = Asset.fromModule(spaceArt);
      await asset.downloadAsync();
      const loaded = await new THREE.TextureLoader().loadAsync(asset.localUri ?? asset.uri);
      loaded.colorSpace = THREE.SRGBColorSpace;
      let result: THREE.Texture = loaded;
      const image = loaded.image as (CanvasImageSource & { width: number; height: number }) | undefined;
      if (typeof document !== "undefined" && image?.width) {
        try {
          result = enrichSpace(image, image.width, image.height);
        } catch {
          result = loaded;
        }
      }
      spaceTexture = result;
      return result;
    })();
    spaceTexturePromise.catch(() => {
      spaceTexturePromise = null;
    });
  }
  return spaceTexturePromise;
}

function useSpaceBackground() {
  const scene = useThree((state) => state.scene);
  const size = useThree((state) => state.size);
  const [texture, setTexture] = useState<THREE.Texture | null>(spaceTexture);
  useEffect(() => {
    if (spaceTexture) {
      setTexture(spaceTexture);
      return;
    }
    let cancelled = false;
    void loadSpaceBackground().then((result) => {
      if (!cancelled) setTexture(result);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!texture) {
      scene.background = new THREE.Color("#05060f");
      return;
    }
    // Crop like "cover" so tall phone screens never squash the planet.
    const ratio = size.width / Math.max(1, size.height) / 1.6;
    texture.repeat.set(Math.min(1, ratio), Math.min(1, 1 / ratio));
    texture.offset.set((1 - texture.repeat.x) * 0.3, (1 - texture.repeat.y) / 2);
    scene.background = texture;
  }, [scene, size, texture]);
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
      scene.environmentIntensity = 0.85;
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
  useSpaceBackground();
  useEnvironment();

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

  const textures = useMemo(
    () => ({
      glow: glowTexture(),
      ring: ringTexture(),
      powers: { spread: powerTexture("spread"), rapid: powerTexture("rapid"), shield: powerTexture("shield"), repair: powerTexture("repair") },
    }),
    [],
  );

  const shipRef = useRef<THREE.Group>(null);
  const shieldRef = useRef<THREE.Mesh>(null);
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

  function react(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "explode") {
        const palette = event.color === "magenta" ? ["#ff4fd8", "#ff8ae8", "#ffd1f6", "#ff6a3d"] : ["#ffcf5a", "#ff8a2a", "#ff4d1c", "#fff2c4"];
        burst(event.x, event.z, Math.round(16 + event.size * 16), 4 + event.size * 3, 0.1, 0.75, palette);
        if (event.color === "rock") burst(event.x, event.z, Math.round(8 + event.size * 8), 3 + event.size * 2, 0.13, 0.9, ["#8a6a52", "#5c4a40", "#b08a66"]);
        flash(event.x, event.z, event.size * 3.4, 0.32, event.color === "magenta" ? "#ff5ad0" : "#ff9a3a");
        flash(event.x, event.z, event.size * 4.4, 0.45, event.color === "magenta" ? "#ff9ae6" : "#ffd08a", true);
        if (event.size > 1.1) shake.current = Math.max(shake.current, event.size * 0.12);
      } else if (event.type === "spark") {
        burst(event.x, event.z, 4, 4, 0.06, 0.25, ["#9ff0ff", "#ffffff"]);
        flash(event.x, event.z, 0.9, 0.12, "#8fe8ff");
      } else if (event.type === "damage") {
        burst(event.x, event.z, 30, 7, 0.1, 0.6, ["#ff5a3c", "#ffd27a", "#ffffff"]);
        flash(event.x, event.z, 4, 0.4, "#ff4030");
        shake.current = 0.45;
      } else if (event.type === "pickup") {
        flash(event.x, event.z, 3.6, 0.5, POWER_COLORS[event.kind], true);
        burst(event.x, event.z, 14, 4, 0.08, 0.5, [POWER_COLORS[event.kind], "#ffffff"]);
      }
    }
  }

  useFrame((_, delta) => {
    const dt = Math.min(delta, 1 / 20);
    if (!paused) {
      clock.current += dt;
      stepGame(game, dt, input);
      if (game.events.length) {
        const events = game.events.splice(0);
        react(events);
        onEvents(events);
      }
    }
    const t = clock.current;
    const step = paused ? 0 : dt;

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
      flame.scale.set(0.55 * flicker, 0.55 * flicker, 1);
    });
    const shield = shieldRef.current;
    if (shield) {
      shield.visible = game.power.shield > 0 && game.phase === "playing";
      shield.position.set(game.ship.x, 0, game.ship.z);
      shield.rotation.y = t * 1.5;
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

    const drawShots = (list: Game["shots"], core: THREE.InstancedMesh | null, glow: THREE.InstancedMesh | null, long: boolean) => {
      if (!core || !glow) return;
      const count = Math.min(list.length, MAX_SHOTS);
      for (let i = 0; i < count; i += 1) {
        const shot = list[i];
        dummy.position.set(shot.x, 0, shot.z);
        dummy.rotation.set(0, Math.atan2(shot.vx, shot.vz), 0);
        const pulse = long ? 1 : 1 + Math.sin(t * 18 + shot.id) * 0.18;
        dummy.scale.set(pulse, pulse, long ? 1 : pulse);
        dummy.updateMatrix();
        core.setMatrixAt(i, dummy.matrix);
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
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(p.size * (0.35 + age * 0.65));
        dummy.updateMatrix();
        sparks.setMatrixAt(i, dummy.matrix);
        sparks.setColorAt(i, tint.copy(p.color).multiplyScalar(Math.min(1, age * 1.6)));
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
      material.opacity = (1 - age) * (f.ring ? 0.8 : 1);
      mesh.position.set(f.x, 0.3, f.z);
      mesh.scale.setScalar(f.size * (f.ring ? 0.25 + age : 0.6 + age * 0.6));
    });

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
      <hemisphereLight args={["#9db8ff", "#2a1030", 0.55]} />
      <directionalLight position={[-7, 10, 4]} intensity={2.5} color="#fff0dc" />
      <directionalLight position={[8, 3, -6]} intensity={1.5} color="#5f8dff" />
      {/* Low rim light from the far edge of the flight plane, catching hull silhouettes and rock facets. */}
      <directionalLight position={[2, 1.2, -12]} intensity={1.3} color="#8fd8ff" />

      <points ref={starRef} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[stars, 3]} />
        </bufferGeometry>
        <pointsMaterial map={starMap ?? undefined} color="#cfe0ff" size={0.16} sizeAttenuation transparent opacity={0.9} depthWrite={false} />
      </points>
      <points ref={farStarRef} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[farStars, 3]} />
        </bufferGeometry>
        <pointsMaterial map={starMap ?? undefined} color="#9fb4e8" size={0.07} sizeAttenuation transparent opacity={0.6} depthWrite={false} />
      </points>
      <points ref={nearStarRef} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[nearStars, 3]} />
        </bufferGeometry>
        <pointsMaterial map={starMap ?? undefined} color="#ffffff" size={0.26} sizeAttenuation transparent opacity={0.75} depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>

      <group ref={shipRef}>
        {player ? <primitive object={player} scale={0.95} /> : null}
        {[-0.32, 0.32].map((x, index) => (
          <sprite key={x} ref={(node) => { flames.current[index] = node; }} position={[x, 0.02, 1.18]}>
            <spriteMaterial map={textures.glow} color="#48b4ff" {...additive} />
          </sprite>
        ))}
      </group>
      <mesh ref={shieldRef} visible={false}>
        <icosahedronGeometry args={[1.45, 2]} />
        <meshBasicMaterial color="#48d4ff" wireframe opacity={0.3} {...additive} />
      </mesh>

      {rockGeometries?.map((rock, variant) => (
        <instancedMesh
          key={variant}
          ref={(node) => { rockRefs.current[variant] = node; }}
          args={[rock.geometry, rock.material, MAX_ROCKS]}
          count={0}
          frustumCulled={false}
        />
      ))}
      {drones.map((copy, index) => <primitive key={index} object={copy.group} />)}
      {bossCopies.map((copy, index) => <primitive key={index} object={copy.group} scale={1.15} />)}

      <instancedMesh ref={shotCores} args={[undefined, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <boxGeometry args={[0.07, 0.07, 0.75]} />
        <meshBasicMaterial color="#e8feff" toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={shotGlows} args={[undefined, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <boxGeometry args={[0.2, 0.12, 1.05]} />
        <meshBasicMaterial color="#1fb6ff" opacity={0.55} {...additive} />
      </instancedMesh>
      <instancedMesh ref={enemyCores} args={[undefined, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <sphereGeometry args={[0.13, 10, 10]} />
        <meshBasicMaterial color="#ffe3ec" toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={enemyGlows} args={[undefined, undefined, MAX_SHOTS]} count={0} frustumCulled={false}>
        <sphereGeometry args={[0.27, 12, 12]} />
        <meshBasicMaterial color="#ff2860" opacity={0.6} {...additive} />
      </instancedMesh>

      <instancedMesh ref={particleMesh} args={[undefined, undefined, MAX_PARTICLES]} count={0} frustumCulled={false}>
        <icosahedronGeometry args={[1, 0]} />
        <meshBasicMaterial {...additive} />
      </instancedMesh>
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
