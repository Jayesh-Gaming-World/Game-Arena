// The link between a game's loading screen and its 3D stage. The handle is stable for the life of
// the gate, so it crosses the React Three Fiber canvas boundary without re-rendering anything.
import { createContext, useContext, useLayoutEffect } from "react";

export type GateHandle = {
  frame: (moving?: boolean) => void;
  /** Runs the callback once every essential asset is in memory. Returns unsubscribe. */
  whenAssetsReady: (callback: () => void) => () => void;
  /** The stage has drawn the loaded scene. */
  sceneReady: () => void;
  isDeferred: (moduleId: number) => boolean;
  whenPlayable: (callback: () => void) => () => void;
  reportFailure: () => void;
  /** Whether a 3D stage is on screen and must be drawn before play. */
  setSceneExpected: (expected: boolean) => void;
  /** The game could not be downloaded: drop the loading screen so its error message shows. */
  dismiss: () => void;
};

export const GameGateContext = createContext<GateHandle | null>(null);

/** For games whose stage mounts later (Cricket Smash): covers the screen again while it draws. */
export function useGameScene(expected: boolean) {
  const gate = useContext(GameGateContext);
  useLayoutEffect(() => {
    gate?.setSceneExpected(expected);
  }, [gate, expected]);
}
