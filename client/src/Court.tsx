import { Canvas } from "@react-three/fiber/native";
import { StyleSheet, View } from "react-native";
import * as THREE from "three";
import { gameStageFrame } from "./GameFrame";
import { CourtHud } from "./CourtHud";
import { CourtWorld } from "./CourtWorld";
import type { PracticeState } from "./freeThrow";

export function Court({ practice }: { practice: PracticeState }) {
  return (
    <View style={styles.court} accessibilityLabel="3D free-throw practice court">
      <Canvas
        shadows
        camera={{ fov: 46, near: 0.1, far: 60, position: [0.15, 2.45, -3.85] }}
        gl={{ toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.0 }}
        style={styles.canvas}
      >
        <CourtWorld practice={practice} />
      </Canvas>
      <CourtHud practice={practice} />
    </View>
  );
}

const styles = StyleSheet.create({
  court: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 960 / 540,
    backgroundColor: "#142033",
    position: "relative",
  },
  canvas: {
    ...StyleSheet.absoluteFill,
  },
});
