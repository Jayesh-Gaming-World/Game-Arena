/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useMemo } from "react";
import * as THREE from "three";

// Court bounds in game space, matching the Blender court slab.
const MIN_X = -7.2;
const MAX_X = 7.2;
const MIN_Z = -1.7;
const MAX_Z = 16.5;
const PX = 112;

function random(seed: number) {
  const value = Math.sin(seed * 127.1) * 43758.5453;
  return value - Math.floor(value);
}

function courtTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((MAX_X - MIN_X) * PX);
  canvas.height = Math.round((MAX_Z - MIN_Z) * PX);
  const ctx = canvas.getContext("2d");
  if (!ctx) return new THREE.CanvasTexture(canvas);
  const px = (x: number) => (x - MIN_X) * PX;
  const pz = (z: number) => (z - MIN_Z) * PX;

  // Maple strips with random board lengths, tones and grain.
  const strip = 0.2 * PX;
  let seed = 1;
  for (let x = 0; x < canvas.width; x += strip) {
    let z = -random(seed++) * 2 * PX;
    while (z < canvas.height) {
      const length = (1.2 + random(seed++) * 2.2) * PX;
      const light = 48 + random(seed++) * 13;
      ctx.fillStyle = `hsl(${28 + random(seed++) * 6}, ${50 + random(seed++) * 10}%, ${light}%)`;
      ctx.fillRect(x, z, strip, length);
      for (let g = 0; g < 5; g += 1) {
        ctx.fillStyle = `rgba(92, 48, 16, ${0.05 + random(seed++) * 0.09})`;
        ctx.fillRect(x + random(seed++) * strip, z, 1 + random(seed++) * 1.6, length);
      }
      ctx.fillStyle = "rgba(55, 28, 10, 0.55)";
      ctx.fillRect(x, z, strip, 2);
      ctx.fillRect(x, z, 1.5, length);
      // Fine lengthwise grain fibres and a faint polished highlight down each board.
      for (let g = 0; g < 9; g += 1) {
        ctx.fillStyle = "rgba(255, 226, 180, " + (0.03 + random(seed++) * 0.05) + ")";
        ctx.fillRect(x + random(seed++) * strip, z, 0.8, length * (0.4 + random(seed++) * 0.6));
      }
      ctx.fillStyle = "rgba(255, 240, 214, 0.05)";
      ctx.fillRect(x + strip * 0.3, z, strip * 0.18, length);
      z += length;
    }
  }

  // Painted areas.
  ctx.fillStyle = "rgba(24, 52, 108, 0.9)";
  ctx.fillRect(px(-2.45), pz(7.4), 4.9 * PX, 6 * PX);
  ctx.fillRect(0, pz(MIN_Z), 0.42 * PX, canvas.height);
  ctx.fillRect(canvas.width - 0.42 * PX, pz(MIN_Z), 0.42 * PX, canvas.height);
  ctx.fillRect(0, pz(MAX_Z - 0.5), canvas.width, 0.5 * PX);

  // Crisp painted lines with a hairline darker edge so they read sharply on the gloss.
  ctx.strokeStyle = "rgba(120, 70, 30, 0.35)";
  ctx.lineWidth = 0.1 * PX;
  ctx.strokeRect(px(-2.45), pz(7.4), 4.9 * PX, 6 * PX);
  ctx.strokeStyle = "#fffaf0";
  ctx.lineWidth = 0.075 * PX;
  ctx.strokeRect(px(-2.45), pz(7.4), 4.9 * PX, 6 * PX);
  ctx.strokeRect(px(-6.72), pz(MIN_Z - 1), 13.44 * PX, (13.35 - MIN_Z + 1) * PX);
  ctx.beginPath();
  ctx.moveTo(px(-1.8), pz(0.1));
  ctx.lineTo(px(1.8), pz(0.1));
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px(0), pz(0.1), 1.83 * PX, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px(0), pz(7.4), 1.83 * PX, Math.PI, Math.PI * 2);
  ctx.stroke();

  // Center logo, turned so it reads correctly from the shooter.
  ctx.save();
  ctx.translate(px(0), pz(6.2));
  ctx.rotate(Math.PI);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#e8772e";
  ctx.beginPath();
  ctx.arc(0, 0, 1.15 * PX, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 0.05 * PX;
  ctx.strokeStyle = "#3a1c0a";
  ctx.beginPath();
  ctx.moveTo(-1.15 * PX, 0);
  ctx.lineTo(1.15 * PX, 0);
  ctx.moveTo(0, -1.15 * PX);
  ctx.lineTo(0, 1.15 * PX);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(-1.45 * PX, 0, 1.0 * PX, -0.82, 0.82);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(1.45 * PX, 0, 1.0 * PX, Math.PI - 0.82, Math.PI + 0.82);
  ctx.stroke();
  ctx.fillStyle = "rgba(20, 36, 78, 0.94)";
  ctx.fillRect(-2.2 * PX, -0.34 * PX, 4.4 * PX, 0.68 * PX);
  ctx.fillStyle = "#fff4dc";
  ctx.font = `900 ${0.4 * PX}px system-ui, sans-serif`;
  ctx.fillText("FAST HOOPS", 0, 0.02 * PX);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function CourtFloor() {
  const gl = useThree((state) => state.gl);
  const texture = useMemo(() => {
    const map = courtTexture();
    map.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
    return map;
  }, [gl]);
  return (
    <group>
      <mesh position={[0, -0.05, 5.2]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[24.4, 30.4]} />
        <meshStandardMaterial color="#151b2b" roughness={0.85} />
      </mesh>
      <mesh position={[0, 0.03, (MIN_Z + MAX_Z) / 2]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[MAX_X - MIN_X, MAX_Z - MIN_Z]} />
        <meshPhysicalMaterial
          map={texture}
          roughness={0.36}
          metalness={0.02}
          envMapIntensity={0.7}
          color="#e9e0d6"
          clearcoat={0.55}
          clearcoatRoughness={0.22}
          reflectivity={0.6}
        />
      </mesh>
    </group>
  );
}

function ledTexture(repeat: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#0a1022";
    ctx.fillRect(0, 0, 1024, 96);
    ctx.font = "900 52px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffb347";
    ctx.fillText("GAME ARENA", 30, 50);
    ctx.fillStyle = "#ffffff";
    ctx.fillText("\u25CF", 390, 50);
    ctx.fillStyle = "#6fd3ff";
    ctx.fillText("FAST HOOPS", 455, 50);
    ctx.fillStyle = "#ffffff";
    ctx.fillText("\u25CF", 965, 50);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.repeat.set(repeat, 1);
  texture.anisotropy = 4;
  return texture;
}

export function AdBoards() {
  const boards = useMemo(
    () => [
      { position: [0, 0.3, 16.32] as const, rotation: Math.PI, length: 15.4, texture: ledTexture(3) },
      { position: [-7.55, 0.3, 7.4] as const, rotation: Math.PI / 2, length: 17.8, texture: ledTexture(4) },
      { position: [7.55, 0.3, 7.4] as const, rotation: -Math.PI / 2, length: 17.8, texture: ledTexture(4) },
    ],
    [],
  );
  useFrame((_, delta) => {
    for (const board of boards) board.texture.offset.x = (board.texture.offset.x + delta * 0.04) % 1;
  });
  return (
    <group>
      {boards.map((board) => (
        <group key={board.position.join(",")} position={board.position} rotation={[0, board.rotation, 0]}>
          <mesh position={[0, 0, -0.06]}>
            <boxGeometry args={[board.length + 0.08, 0.62, 0.1]} />
            <meshStandardMaterial color="#0b0d14" roughness={0.4} metalness={0.5} />
          </mesh>
          <mesh>
            <planeGeometry args={[board.length, 0.52]} />
            <meshBasicMaterial map={board.texture} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}
