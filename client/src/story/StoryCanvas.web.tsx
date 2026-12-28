import { Canvas } from "../ArenaCanvas";
import type { ReactNode } from "react";
import { useCanvasQuality, useGraphicsQuality } from "../graphicsQuality";
import { View, Text, StyleSheet } from "react-native";
import * as THREE from "three";
import { StoryCanvasSignal } from "./StoryCanvasSignal";
import type { StoryCamera } from "./StoryStage";

export function StoryCanvas({children,camera,background,blocked,foreground,onReady}: {children:ReactNode;camera:StoryCamera;background:string;blocked:boolean;foreground:boolean;onReady:()=>void}) {
  const quality=useCanvasQuality("percentage");
  const {high}=useGraphicsQuality();
  return <Canvas {...quality} camera={camera} frameloop={foreground?(blocked?"demand":"always"):"never"}
    gl={{antialias:high,alpha:false,toneMapping:THREE.ACESFilmicToneMapping,toneMappingExposure:1.06}}
    onCreated={({gl})=>gl.setClearColor(background,1)} style={styles.canvas}
    fallback={<View style={styles.fallback}><Text style={styles.text}>3D graphics are unavailable on this device. Enable WebGL or try another browser.</Text></View>}>
    <StoryCanvasSignal onReady={onReady}/>{children}
  </Canvas>;
}
const styles=StyleSheet.create({canvas:{width:"100%",height:"100%"},
  fallback:{flex:1,justifyContent:"center",alignItems:"center",padding:16,backgroundColor:"#172132"},text:{color:"#ffe3b2",textAlign:"center"}});
