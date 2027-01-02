import { lazy, Suspense, useEffect, type ComponentProps, type ComponentType } from "react";
import type { DeveloperTools as Tools } from "./DeveloperTools";

type Props = ComponentProps<typeof Tools>;

function Unavailable({ onClose }: Props) {
  useEffect(() => {
    globalThis.alert?.("Developer tools could not load. Reload to try again.");
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

// Only developers open this menu, so other players never download it.
const Screen = lazy<ComponentType<Props>>(() => import("./DeveloperTools")
  .then(module => ({ default: module.DeveloperTools }))
  .catch(() => ({ default: Unavailable })));

export function DeveloperTools(props: Props) {
  return <Suspense fallback={null}><Screen {...props} /></Suspense>;
}
