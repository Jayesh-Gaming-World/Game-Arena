import { useFrame } from "@react-three/fiber";
import { useRef } from "react";

// Let the initial demand frame draw before allowing the simulation to advance.
export function StoryCanvasSignal({onReady}:{onReady:()=>void}){
  const signaled=useRef(false);
  useFrame(()=>{if(!signaled.current){signaled.current=true;onReady();}});
  return null;
}
