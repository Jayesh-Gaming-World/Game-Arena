import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { createSpacebarStartReplay } from "./spacebarStartReplay";

/**
 * React hook (see spacebarStartReplay.ts): press Space to start (start/ready screen) or replay (finished screen).
 * `active` says whether one of those screens is showing; `blocked` is the game's input lock.
 */
export function useSpacebarStartReplay(active: boolean, onAction: () => void, blocked = false): void {
  const activeRef = useRef(active);
  activeRef.current = active;
  const actionRef = useRef(onAction);
  actionRef.current = onAction;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const controller = createSpacebarStartReplay({
      isActive: () => activeRef.current,
      isBlocked: () => blockedRef.current,
      onAction: () => actionRef.current(),
    });
    const onKeyDown = (event: KeyboardEvent) => {
      controller.keyDown(event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      controller.keyUp(event);
    };
    // Losing focus can swallow the key-up, so never keep holding across a blur.
    const onBlur = () => controller.reset();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}
