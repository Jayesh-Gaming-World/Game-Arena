import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const read = path => readFileSync(new URL("../client/src/hyperpuck/" + path, import.meta.url), "utf8");
const world = read("World.tsx");
const section = (from, to) => {
  const start = world.indexOf(from), end = world.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, "expected " + from + " section");
  return world.slice(start, end);
};
const numbers = (text, key) => [...text.matchAll(new RegExp(key + "\\s*[:=]\\s*\\{?([\\d.]+)", "g"))].map(m => Number(m[1]));

test("loaded and fallback strikers have matte shells and modest emission, no luminous ground halo or local spotlight", () => {
  const materials = section("function teamMallet", "function ContactShadow");
  const roughness = numbers(materials, "roughness");
  assert(roughness.length >= 6);
  assert(roughness.every(n => n >= 0.5), "solid matte striker materials");
  const emission = numbers(materials, "emissiveIntensity");
  assert(emission.length >= 6);
  assert(emission.every(n => n <= 0.15), "no bright self-lit striker");
  const coat = numbers(materials, "clearcoat");
  assert(coat.length >= 2 && coat.every(n => n <= 0.1));
  const mallet = section("const Mallet = React.forwardRef", "const TRAIL_POINTS");
  assert.match(mallet, /<ContactShadow radius=\{MALLET_RADIUS\}/);
  assert.doesNotMatch(mallet, /<pointLight|map=\{glow\}/);
  assert.match(world, /color=\{mirror \? "#da4a59" : "#299de4"\}/);
  assert.match(world, /color=\{mirror \? "#299de4" : "#da4a59"\}/);
});

test("puck stays readable with limited emission and small, subdued moving light", () => {
  const p = section("const puckMesh = useMemo", "const playerRef");
  assert(numbers(p, "emissiveIntensity").every(n => n <= 0.25));
  assert.match(p, /#ffd28c/);
  assert.match(world, /puckLight\.current\.intensity = game\.phase === "goal" \? 0\.1 : 0\.25 \+ heat \* 0\.2/);
  const halo = section("<mesh ref={haloRef}", "<Impacts ref={impacts}");
  assert.match(halo, /opacity=\{0\.12\}/);
  assert.match(world, /flashAi\.current\.intensity = effects\.flashAi \* 6/);
  assert.match(world, /flashPlayer\.current\.intensity = effects\.flashPlayer \* 6/);
});

test("High bloom and mirror remain available but do not dominate the rink", () => {
  const stage = read("Stage.web.tsx"), mirror = read("Reflection.tsx");
  const bloom = stage.match(/new UnrealBloomPass\(new THREE\.Vector2\(256, 256\), ([\d.]+), ([\d.]+), ([\d.]+)\)/);
  assert(bloom && +bloom[1] <= 0.15 && +bloom[2] <= 0.3 && +bloom[3] >= 1.2);
  assert.match(stage, /\{high \? <Bloom \/> : null\}/);
  const factor = mirror.match(/sum \* fresnel \* \(1\.0 - rough \* 0\.75\) \* ([\d.]+)/);
  assert(factor && +factor[1] <= 0.25);
  assert.match(world, /\{surface && high \? <IceReflection wear=\{surface\.rough\} \/> : null\}/);
  assert.match(world, /emissiveIntensity=\{texture \? 0\.11 : 0\}/);
  assert.match(world, /hemisphereLight args=\{\["#c7ddff", "#201926", 0\.8\]\}/);
});
