import { Canvas } from "@react-three/fiber";
import { StyleSheet, View } from "react-native";
import * as THREE from "three";
import { MaximizeButton } from "./GameFrame";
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
    // The button sits beside the stage, not in it, so the mouse pointer stays visible over it.
    <View>
    <View nativeID="bullseye-stage" style={styles.stage} accessibilityLabel="3D first-person dartboard">
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ fov: 50, near: 0.05, far: 60, position: [0.15, 0.25, 8.9] }}
        gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.2 }}
        style={styles.canvas}
      >
        <BullseyeWorld {...props} />
      </Canvas>
    </View>
      <MaximizeButton />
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
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(232, 119, 46, 0.22)",
    borderWidth: 3,
    borderColor: "#d9a441",
    overflow: "hidden",
  },
  canvas: { width: "100%", height: "100%" },
});
