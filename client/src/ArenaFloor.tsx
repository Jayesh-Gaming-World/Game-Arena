/* eslint-disable react/no-unknown-property */
import { useFrame, useThree } from "@react-three/fiber";
import { useMemo } from "react";
import * as THREE from "three";

// The lacquered maple comes from court.glb: baked albedo (paint, logos and ambient occlusion),
// board-seam normals and a varnish roughness map.
export function CourtFloor({ model }: { model: THREE.Group }) {
  const gl = useThree((state) => state.gl);
  const court = useMemo(() => {
    const anisotropy = Math.min(16, gl.capabilities.getMaxAnisotropy());
    model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      const material = mesh.material as THREE.MeshStandardMaterial;
      material.envMapIntensity = 0.35;
      material.metalness = 0;
      material.metalnessMap = null;
      // The packed map already is the final roughness.
      material.roughness = 1.45;
      for (const map of [material.map, material.normalMap, material.roughnessMap]) {
        if (map) {
          map.anisotropy = anisotropy;
          map.needsUpdate = true;
        }
      }
    });
    return model;
  }, [gl, model]);
  return (
    <group>
      <mesh position={[0, -0.05, 5.2]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[24.4, 30.4]} />
        <meshStandardMaterial color="#10141f" roughness={0.85} />
      </mesh>
      <primitive object={court} />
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
  if (ctx) {
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    for (let x = 0; x < 1024; x += 4) ctx.fillRect(x, 0, 1, 96);
    for (let y = 0; y < 96; y += 4) ctx.fillRect(0, y, 1024, 1);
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
            <meshBasicMaterial map={board.texture} color={[1.55, 1.55, 1.55]} />
          </mesh>
        </group>
      ))}
    </group>
  );
}
