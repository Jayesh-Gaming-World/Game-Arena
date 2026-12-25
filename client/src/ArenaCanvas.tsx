import { Canvas as FiberCanvas } from "@react-three/fiber";
import type { ComponentProps } from "react";
import { useGraphicsQuality } from "./graphicsQuality";

// Keep Three.js in the lazy game bundles. Fiber applies changes to the active renderer.
export function Canvas(props: ComponentProps<typeof FiberCanvas>) {
  const { low } = useGraphicsQuality();
  return (
    <FiberCanvas
      {...props}
      dpr={low ? 1 : props.dpr}
      shadows={low ? false : props.shadows}
    />
  );
}
