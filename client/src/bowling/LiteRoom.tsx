// Low Quality (Data Saver) stand-in for the sculpted alley model: the same lanes, gutters and pin
// deck in flat-shaded boxes, so nothing has to be downloaded and only three lights are shaded.
import { memo } from "react";

const LANES = [-2, -1, 0, 1, 2];

type Vec = [number, number, number];

function Slab({ at, size, color, lit = false }: { at: Vec; size: Vec; color: string; lit?: boolean }) {
  return (
    <mesh position={at}>
      <boxGeometry args={size} />
      {lit ? <meshBasicMaterial color={color} /> : <meshLambertMaterial color={color} />}
    </mesh>
  );
}

export const LiteRoom = memo(function LiteRoom() {
  return (
    <>
      <color attach="background" args={["#0d0b1c"]} />
      <hemisphereLight intensity={1.5} color="#f4f1ff" groundColor="#8a6a58" />
      <directionalLight position={[-3, 9, 6]} intensity={1.3} color="#fff0dc" />
      <directionalLight position={[4, 5, 40]} intensity={0.5} color="#dfe6ff" />
      <Slab at={[0, -0.8, 36]} size={[34, 0.4, 92]} color="#15132a" />
      <Slab at={[0, 4.4, -7]} size={[34, 11, 0.5]} color="#1c1838" />
      <Slab at={[0, 6.6, -6.7]} size={[34, 0.09, 0.05]} color="#8f6bff" lit />
      {[-1, 1].map((side) => (
        <group key={side}>
          <Slab at={[side * 16.4, 3, 36]} size={[0.4, 8, 92]} color="#1a1732" />
          <Slab at={[side * 16.1, 4.6, 36]} size={[0.05, 0.1, 92]} color={side < 0 ? "#3fd8ff" : "#b56bff"} lit />
        </group>
      ))}
      {LANES.map((lane) => (
        <group key={lane} position-x={lane * 6.25}>
          {/* Boards: top at y = 0, where the ball and pins stand. */}
          <Slab at={[0, -0.1, 36]} size={[4.28, 0.2, 82]} color={lane ? "#8d6a52" : "#d9a866"} />
          <Slab at={[0, 0.004, 72.6]} size={[4.28, 0.008, 0.1]} color="#4a2c1c" lit />
          <Slab at={[0, 0.004, -0.6]} size={[4.28, 0.006, 4.6]} color={lane ? "#a98868" : "#f1d09a"} />
          <Slab at={[0, 3.9, -5.8]} size={[5.6, 2.8, 0.3]} color="#2c2150" />
          <Slab at={[0, 2.5, -5.6]} size={[5.6, 0.08, 0.05]} color="#ffbc60" lit />
          {[-1, 1].map((side) => (
            <group key={side}>
              <Slab at={[side * 2.58, -0.34, 36]} size={[0.85, 0.06, 82]} color="#262839" />
              <Slab at={[side * 3.07, -0.05, 36]} size={[0.11, 0.55, 82]} color="#3a3560" />
            </group>
          ))}
        </group>
      ))}
      {[-3, -2, -1, 0, 1, 2, 3].map((arrow) => (
        <mesh key={arrow} position={[arrow * 0.52, 0.012, 52 + Math.abs(arrow) * 1.2]} rotation-x={-Math.PI / 2}>
          <circleGeometry args={[0.17, 3, Math.PI / 2]} />
          <meshBasicMaterial color="#6b3324" />
        </mesh>
      ))}
    </>
  );
});
