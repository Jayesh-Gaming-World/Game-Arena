import { Canvas } from "@react-three/fiber/native";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import { HyperPuckWorld, type WorldProps } from "./World";

export function HyperPuckStage(props: WorldProps) {
  return (
    <Canvas
      camera={{ fov: 50, near: 0.3, far: 80, position: [0, 4.6, 6.8] }}
      gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
      style={styles.canvas}
    >
      <HyperPuckWorld {...props} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { ...StyleSheet.absoluteFill },
});
