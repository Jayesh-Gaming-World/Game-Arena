import { useContext, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";
import { GameGateContext } from "../gameGateContext";

// The shared gate starts timing at tile selection. An SVG screen is playable
// on its first committed paint and needs no 3D shader warm-up.
export function useClubPerformance(moving: boolean) {
  const gate = useContext(GameGateContext);
  const sample = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!gate || Platform.OS !== "web") return;
    const ready = requestAnimationFrame(() => gate.sceneReady());
    return () => {
      cancelAnimationFrame(ready);
      if (sample.current !== undefined) cancelAnimationFrame(sample.current);
      sample.current = undefined;
    };
  }, [gate]);

  // Coalesce input + network updates and exclude time between shots.
  useLayoutEffect(() => {
    if (!gate || Platform.OS !== "web") return;
    if (!moving || document.hidden) {
      if (sample.current !== undefined) cancelAnimationFrame(sample.current);
      sample.current = undefined;
      gate.frame(false);
    } else if (sample.current === undefined) {
      sample.current = requestAnimationFrame(() => {
        sample.current = undefined;
        gate.frame();
      });
    }
  });
}
