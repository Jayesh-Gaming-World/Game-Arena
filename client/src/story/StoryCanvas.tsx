import { Canvas } from "@react-three/fiber/native";
import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import * as THREE from "three";
import { useGameSessionVisible } from "../gameSessionContext";
import { StoryCanvasSignal } from "./StoryCanvasSignal";
import type { StoryCamera } from "./StoryStage";

export function StoryCanvas({children,camera,background,blocked,foreground,onReady}: {children:ReactNode;camera:StoryCamera;background:string;blocked:boolean;foreground:boolean;onReady:()=>void}) {
  const visible=useGameSessionVisible();
  return <Canvas frameloop={visible&&foreground?(blocked?"demand":"always"):"never"} camera={camera}
    gl={{toneMapping:THREE.ACESFilmicToneMapping,toneMappingExposure:1.06}} style={styles.canvas}
    onCreated={({gl})=>gl.setClearColor(background,1)}><StoryCanvasSignal onReady={onReady}/>{children}</Canvas>;
}
const styles=StyleSheet.create({canvas:{...StyleSheet.absoluteFill}});
