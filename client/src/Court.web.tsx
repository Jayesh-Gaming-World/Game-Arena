import { useCanvasQuality, useGraphicsQuality } from "./graphicsQuality";
import { StagePoster } from "./StagePoster";
import { Canvas } from "./ArenaCanvas";
import { memo, useCallback, useContext, useEffect, useState } from "react";
import { useDuel } from "./club/arenaDuel";
import { GameGateContext } from "./gameGateContext";
import { Image, StyleSheet, View } from "react-native";
import * as THREE from "three";
import { CourtHud } from "./CourtHud";
import { MaximizeButton, gameStageFrame } from "./GameFrame";
import { CourtWorld } from "./CourtWorld";
import type { PracticeState } from "./freeThrow";
import { WarmShaders } from "./warmShaders";

const MemoWorld = memo(CourtWorld);

export function Court({ practice }: { practice: PracticeState }) {
  const quality = useCanvasQuality("percentage");
  const { high } = useGraphicsQuality();
  // Medium retains its models, resolution and shadows. Request MSAA only
  // for a new High court context: it stalls controls on constrained renderers.
  const duel = useDuel("basketball");
  const gate = useContext(GameGateContext);
  const [gateReady, setGateReady] = useState(false);
  const [worldReady, setWorldReady] = useState(false);
  const markWorldReady = useCallback(() => setWorldReady(true), []);
  useEffect(() => gate?.whenPlayable(() => setGateReady(true)), [gate]);
  // The non-High Solo pre-Start card needs its loaded scene, not continuous
  // GPU work. The mutable practice phase is refreshed by App at each boundary.
  const idle = !high && gateReady && worldReady && practice.phase === "ready" && !duel;
  useEffect(() => { if (idle) gate?.frame(false); }, [gate, idle]);
  return (
    <View style={styles.court} accessibilityLabel="3D free-throw practice court">
      <StagePoster source={require("../assets/fast-hoops-card.png")} />
      <Canvas
        {...quality}
        frameloop={idle ? "demand" : "always"}
        camera={{ fov: 62, near: 0.05, far: 60, position: [0.28, 1.95, -0.53] }}
        gl={{ antialias: high, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05, powerPreference: "high-performance" }}
        style={styles.canvas}
        onCreated={({ gl }) => { gl.debug.checkShaderErrors = false; gl.setClearColor("#070a12", 1); }}
      >
        <MemoWorld practice={practice} onReady={markWorldReady} />
        <WarmShaders moving={!idle} />
      </Canvas>
      <CourtHud practice={practice} />
      <MaximizeButton />
    </View>
  );
}

const styles = StyleSheet.create({
  court: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 960 / 540,
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(232, 119, 46, 0.22)",
    backgroundColor: "#142033",
    position: "relative",
  },
  canvas: {
    width: "100%",
    height: "100%",
    backgroundColor: "#070a12",
    opacity: 0,
    zIndex: 1,
  },
});
