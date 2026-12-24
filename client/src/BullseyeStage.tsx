import { Canvas } from "@react-three/fiber/native";
import { StyleSheet, View } from "react-native";
import * as THREE from "three";
import { BullseyeWorld, type BoardDart } from "./BullseyeWorld";

export function BullseyeStage(props: {
  aim: BoardDart;
  stuck: BoardDart[];
  flight: BoardDart | null;
  flightStart: number;
  done: boolean;
  onAim: (x: number, y: number) => void;
  onThrow: () => void;
}) {
  return (
    <View nativeID="bullseye-stage" style={styles.stage} accessibilityLabel="3D first-person dartboard">
      <Canvas
        shadows
        camera={{ fov: 50, near: 0.05, far: 60, position: [0.15, 0.25, 8.9] }}
        gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.2 }}
        style={styles.canvas}
      >
        <BullseyeWorld {...props} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    width: "100%",
    aspectRatio: 600 / 560,
    maxHeight: 560,
    backgroundColor: "#0b0f1a",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#d9a441",
    overflow: "hidden",
  },
  canvas: { ...StyleSheet.absoluteFill },
});
