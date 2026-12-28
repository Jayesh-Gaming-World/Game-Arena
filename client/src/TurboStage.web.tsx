import { Canvas } from "./ArenaCanvas";
import { useContext, useEffect, useState } from "react";
import { useDuel } from "./club/arenaDuel";
import { GameGateContext } from "./gameGateContext";
import { useGameSessionVisible } from "./gameSessionContext";
import { useCanvasQuality, useGraphicsQuality } from "./graphicsQuality";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import type { Game, GameEvent, Input } from "./turbo";
import { TurboEffects } from "./turboEffects";
import type { RivalTrack } from "./turboRival";
import type { TurboTrackId } from "./turboTracks";
import { TurboWorld } from "./TurboWorld";
import { WarmShaders } from "./warmShaders";

export function TurboStage(props: { game: Game; input: Input; paused: boolean; rival?: RivalTrack; paint?: string | null; track?: TurboTrackId; onEvents: (events: GameEvent[]) => void }) {
  const webSessionActive = useGameSessionVisible();
  const quality = useCanvasQuality("percentage");
  const { high } = useGraphicsQuality();
  const duel = useDuel("turbo_rush");
  const gate = useContext(GameGateContext);
  const [gateReady, setGateReady] = useState(false);
  const [worldReady, setWorldReady] = useState(false);
  useEffect(() => gate?.whenPlayable(() => setGateReady(true)), [gate]);
  // Keep the loaded Medium/Low Solo card on its last drawn scene. The first
  // model frames, High attract animation, and any authoritative online stage
  // (even before a race/rival is attached) must keep rendering.
  const idle = !high && gateReady && worldReady && props.game.phase === "ready" && !duel && !props.rival;
  useEffect(() => { if (idle) gate?.frame(false); }, [gate, idle]);
  return (
    <Canvas
      {...quality}
      frameloop={idle ? "demand" : "always"}
      camera={{ fov: 50, near: 0.3, far: 900, position: [0, 3.2, 8] }}
      // Reserve multisampling for High; Medium keeps its geometry and resolution.
      gl={{ antialias: high, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.94 }}
      style={styles.canvas}
      onCreated={({ gl }) => { gl.debug.checkShaderErrors = false; gl.setClearColor("#3a1442", 1); }}
    >
      <TurboWorld {...props} webSessionActive={webSessionActive} onReady={() => setWorldReady(true)} />
      <WarmShaders moving={!idle} />
      {high ? <TurboEffects /> : null}
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { width: "100%", height: "100%", backgroundColor: "#3a1442", opacity: 0, zIndex: 1 },
});
