import { Canvas } from "@react-three/fiber";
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
        dpr={[1, 2]}
        camera={{ fov: 50, near: 0.05, far: 60, position: [0.15, 0.25, 8.9] }}
        gl={{ antialias: true, alpha: false, toneMapping: THREE.NoToneMapping }}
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
    backgroundColor: "#1d1410",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#6d432c",
    overflow: "hidden",
  },
  canvas: { width: "100%", height: "100%" },
});
