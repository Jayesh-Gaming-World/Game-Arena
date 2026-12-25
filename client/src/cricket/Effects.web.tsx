import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as T from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

// Broadcast-style finish: a touch more saturation and contrast with soft corner falloff.
const grade = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: "varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}",
  fragmentShader: `uniform sampler2D tDiffuse;varying vec2 vUv;
  void main(){
    vec3 c=texture2D(tDiffuse,vUv).rgb;
    float l=dot(c,vec3(.2126,.7152,.0722));
    c=mix(vec3(l),c,1.08);
    c=mix(c,c*c*(3.0-2.0*c),.14);
    vec2 d=vUv-.5;
    c*=1.0-dot(d,d)*.42;
    gl_FragColor=vec4(c,1.0);
  }`,
};

/** Multisampled HDR frame with selective bloom: only LEDs, floodlights and highlights glow. */
export function Effects() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const composer = useMemo(() => {
    const target = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4 });
    const chain = new EffectComposer(gl, target);
    chain.addPass(new RenderPass(scene, camera));
    chain.addPass(new UnrealBloomPass(new T.Vector2(256, 256), 0.42, 0.45, 1.25));
    chain.addPass(new OutputPass());
    chain.addPass(new ShaderPass(grade));
    return chain;
  }, [gl, scene, camera]);
  useEffect(() => () => {
    composer.passes.forEach((pass) => pass.dispose());
    composer.dispose();
  }, [composer]);
  useEffect(() => {
    composer.setPixelRatio(dpr);
    composer.setSize(size.width, size.height);
  }, [composer, size.width, size.height, dpr]);
  // Priority 1 takes over rendering from React Three Fiber.
  useFrame((_, delta) => composer.render(delta), 1);
  return null;
}
