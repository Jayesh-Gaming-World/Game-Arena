import { useCanvasQuality, useGraphicsQuality } from "./graphicsQuality";
import { StagePoster } from "./StagePoster";
import { useEffect } from "react";
import { Canvas } from "@react-three/fiber";
import { Image, StyleSheet, View } from "react-native";
import * as THREE from "three";
import { MaximizeButton } from "./GameFrame";
import { BullseyeWorld, type BoardDart } from "./BullseyeWorld";
import { WarmShaders } from "./warmShaders";
import { BullseyeBloom } from "./BullseyeBloom";

export function BullseyeStage(props: {
  aim: BoardDart;
  stuck: BoardDart[];
  flight: BoardDart | null;
  flightStart: number;
  done: boolean;
  onAim: (x: number, y: number) => void;
  onThrow: () => void;
}) {
  const quality = useCanvasQuality("percentage");
  const { low } = useGraphicsQuality();
  useEffect(() => {
    // Dress the shared maximize button as a brass pub fitting while Bullseye is open.
    if (typeof document === "undefined") return;
    const style = document.createElement("style");
    style.id = "bullseye-maximize-style";
    style.textContent = BULLSEYE_MAXIMIZE_CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);

  return (
    // The button sits beside the stage, not in it, so the mouse pointer stays visible over it.
    <View nativeID="bullseye-stage-wrap">
    <View nativeID="bullseye-stage" style={styles.stage} accessibilityLabel="3D first-person dartboard">
      <StagePoster source={require("../assets/arena/bullseye.jpg")} />
      <Canvas
        {...quality}
        camera={{ fov: 50, near: 0.05, far: 60, position: [0.15, 0.25, 8.9] }}
        gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.14 }}
        style={styles.canvas}
        onCreated={({ gl }) => { gl.debug.checkShaderErrors = false; gl.setClearColor("#0b0f1a", 1); }}
      >
        <BullseyeWorld {...props} />
        <WarmShaders />
        {low ? null : <BullseyeBloom />}
      </Canvas>
      <View pointerEvents="none" style={styles.vignette} />
      <View pointerEvents="none" style={styles.innerFrame} />
    </View>
      <MaximizeButton />
    </View>
  );
}

const BULLSEYE_MAXIMIZE_CSS = [
  "#bullseye-stage-wrap > #maximize-button {",
  "  background: linear-gradient(180deg, #4a2c18 0%, #2a170d 55%, #1b0e07 100%) !important;",
  "  border: 1.5px solid #e8b260 !important;",
  "  border-radius: 12px !important;",
  "  box-shadow: inset 0 1px 0 rgba(255, 226, 170, 0.45), inset 0 -2px 0 rgba(0, 0, 0, 0.55), 0 4px 12px rgba(0, 0, 0, 0.55), 0 0 14px rgba(232, 178, 96, 0.28) !important;",
  "  transition: transform 120ms ease, box-shadow 120ms ease;",
  "}",
  "#bullseye-stage-wrap > #maximize-button:hover { transform: translateY(-1px); box-shadow: inset 0 1px 0 rgba(255, 226, 170, 0.6), 0 6px 16px rgba(0, 0, 0, 0.6), 0 0 20px rgba(255, 196, 110, 0.5) !important; }",
  "#bullseye-stage-wrap > #maximize-button:active { transform: translateY(1px); }",
].join("\n");

const styles = StyleSheet.create({
  vignette: {
    ...StyleSheet.absoluteFill,
    borderRadius: 13,
    boxShadow: "inset 0 0 90px rgba(18, 7, 2, 0.62), inset 0 -40px 70px rgba(30, 12, 4, 0.35), inset 0 30px 60px rgba(255, 176, 96, 0.06)",
  },
  innerFrame: {
    ...StyleSheet.absoluteFill,
    margin: 5,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: "rgba(255, 214, 150, 0.28)",
  },
  stage: {
    width: "100%",
    aspectRatio: 600 / 560,
    maxHeight: 560,
    backgroundColor: "#0b0f1a",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#c8903f",
    overflow: "hidden",
    boxShadow: "0 0 0 1px rgba(255, 220, 160, 0.35), inset 0 0 0 1px rgba(60, 30, 10, 0.8), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 40px rgba(232, 140, 60, 0.26)",
  },
  canvas: { width: "100%", height: "100%", backgroundColor: "#0b0f1a", opacity: 0, zIndex: 1 },
});
