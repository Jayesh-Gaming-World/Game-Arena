import { Canvas } from "@react-three/fiber";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import * as THREE from "three";
import { CourtHud } from "./CourtHud";
import { CourtWorld } from "./CourtWorld";
import type { PracticeState } from "./freeThrow";

const MemoWorld = memo(CourtWorld);

export function Court({ practice }: { practice: PracticeState }) {
  return (
    <View style={styles.court} accessibilityLabel="3D free-throw practice court">
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ fov: 62, near: 0.05, far: 60, position: [0.28, 1.95, -0.53] }}
        gl={{ antialias: true, alpha: false, toneMapping: THREE.NoToneMapping }}
        style={styles.canvas}
      >
        <MemoWorld practice={practice} />
      </Canvas>
      <CourtHud practice={practice} />
    </View>
  );
}

const styles = StyleSheet.create({
  court: {
    width: "100%",
    aspectRatio: 960 / 540,
    borderWidth: 3,
    borderColor: "#6d432c",
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#142033",
    position: "relative",
  },
  canvas: {
    width: "100%",
    height: "100%",
  },
});
