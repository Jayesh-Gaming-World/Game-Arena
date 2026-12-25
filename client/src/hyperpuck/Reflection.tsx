import { useThree } from "@react-three/fiber";
import React, { useEffect, useMemo } from "react";
import * as THREE from "three";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { CORNER_CHAMFER, TABLE_HALF_X, TABLE_HALF_Z } from "./game";

const shader = {
  name: "IceReflection",
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, wear: { value: null as THREE.Texture | null } },
  vertexShader: `
    uniform mat4 textureMatrix;
    varying vec4 vProj;
    varying vec2 vIce;
    varying vec3 vWorld;
    void main() {
      vProj = textureMatrix * vec4(position, 1.0);
      vIce = position.xy;
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform sampler2D wear;
    varying vec4 vProj;
    varying vec2 vIce;
    varying vec3 vWorld;
    void main() {
      vec2 uv = vProj.xy / vProj.w;
      vec2 iceUv = vec2(vIce.x / ${(TABLE_HALF_X * 2).toFixed(2)} + 0.5, vIce.y / ${(TABLE_HALF_Z * 2).toFixed(2)} + 0.5);
      float rough = texture2D(wear, iceUv).g;
      float spread = 0.0007 + rough * rough * 0.012;
      // A golden-angle disc blur, stretched along the view like light on a polished rink.
      vec3 sum = vec3(0.0);
      for (int i = 0; i < 16; i++) {
        float r = sqrt((float(i) + 0.5) / 16.0);
        float a = float(i) * 2.39996;
        sum += min(texture2D(tDiffuse, uv + vec2(cos(a), sin(a) * 2.2) * r * spread).rgb, vec3(3.0));
      }
      sum /= 16.0;
      vec3 view = normalize(cameraPosition - vWorld);
      float fresnel = 0.2 + 0.8 * pow(1.0 - clamp(view.y, 0.0, 1.0), 2.0);
      gl_FragColor = vec4(sum * fresnel * (1.0 - rough * 0.75) * 0.95, 1.0);
    }`,
};

/** A true mirror pass laid over the playfield, blurred and broken up by the ice's own wear. */
export function IceReflection({ wear }: { wear: THREE.Texture }) {
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const mirror = useMemo(() => {
    const x = TABLE_HALF_X;
    const z = TABLE_HALF_Z;
    const c = CORNER_CHAMFER;
    const shape = new THREE.Shape(
      [[-x + c, -z], [x - c, -z], [x, -z + c], [x, z - c], [x - c, z], [-x + c, z], [-x, z - c], [-x, -z + c]].map(([px, py]) => new THREE.Vector2(px, py)),
    );
    const next = new Reflector(new THREE.ShapeGeometry(shape), { shader, textureWidth: 1024, textureHeight: 768, clipBias: 0.002, multisample: 2 });
    const material = next.material as THREE.ShaderMaterial;
    material.transparent = true;
    material.depthWrite = false;
    material.blending = THREE.AdditiveBlending;
    next.rotation.x = -Math.PI / 2;
    next.position.y = 0.0022;
    next.renderOrder = -1;
    // Layer 1 holds lettering, which would read as broken text if mirrored into the ice.
    const reflect = next.onBeforeRender;
    next.onBeforeRender = (renderer, scene, camera, ...rest) => {
      camera.layers.disable(1);
      reflect.call(next, renderer, scene, camera, ...rest);
      camera.layers.enable(1);
    };
    return next;
  }, []);
  useEffect(() => {
    (mirror.material as THREE.ShaderMaterial).uniforms.wear.value = wear;
  }, [mirror, wear]);
  useEffect(() => {
    const scale = Math.min(dpr, 1.5);
    mirror.getRenderTarget().setSize(Math.round(size.width * scale), Math.round(size.height * scale));
  }, [mirror, size.width, size.height, dpr]);
  useEffect(() => () => {
    mirror.dispose();
    mirror.geometry.dispose();
  }, [mirror]);
  return <primitive object={mirror} />;
}
