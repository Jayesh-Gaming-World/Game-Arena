// Fast Hoops net swish: the rest-pose snapshot must read real xyz positions on every quality tier.
// Medium and Low hoop.glb store the Net positions interleaved with normals, so copying the raw
// attribute array mixed normals into the snapshot and the first made shot rewrote the net into a
// huge cone reaching the floor.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "../client/node_modules/three/build/three.module.js";
import { GLTFLoader } from "../client/node_modules/three/examples/jsm/loaders/GLTFLoader.js";
import { copyPackedPositions } from "../client/src/netRest.ts";
import { HOOP_Y } from "../client/src/freeThrow.ts";

globalThis.self ??= globalThis;

const TIERS = {
  high: "../client/assets/models/hoop.glb",
  medium: "../client/assets/models/medium/hoop.glb",
  low: "../client/assets/models/low/hoop.glb",
};

async function loadNet(path) {
  const buf = readFileSync(new URL(path, import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
  const net = gltf.scene.getObjectByName("Net");
  assert(net?.isMesh, `${path} has a Net mesh`);
  net.geometry = net.geometry.clone();
  return net;
}

function bounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.count; i += 1) {
    const v = [positions.getX(i), positions.getY(i), positions.getZ(i)];
    for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k], v[k]);
      max[k] = Math.max(max[k], v[k]);
    }
  }
  return { min, max };
}

// Mirrors the swish loop in CourtWorld.tsx MovingHoop.
function applySwish(positions, rest, swishSeconds, envelope) {
  for (let index = 0; index < positions.count; index += 1) {
    const x = rest[index * 3];
    const y = rest[index * 3 + 1];
    const z = rest[index * 3 + 2];
    const drop = Math.max(0, HOOP_Y - y);
    const wave = Math.sin(swishSeconds * 22 - drop * 14) * envelope;
    const flare = 1 + envelope * 0.22 * (drop / 0.48);
    positions.setXYZ(index, x * flare + wave * 0.012, y - envelope * drop * 0.18, z * flare + wave * 0.01);
  }
}

for (const [tier, path] of Object.entries(TIERS)) {
  test(`Fast Hoops ${tier} net keeps its shape through and after a made-shot swish`, async () => {
    const net = await loadNet(path);
    const positions = net.geometry.getAttribute("position");
    const before = bounds(positions);
    const normalsBefore = net.geometry.getAttribute("normal");
    const normalSample = Array.from({ length: 30 }, (_, i) => [normalsBefore.getX(i), normalsBefore.getY(i), normalsBefore.getZ(i)]);

    const rest = copyPackedPositions(positions);
    assert.equal(rest.length, positions.count * 3);
    for (let i = 0; i < positions.count; i += 1) {
      assert.equal(rest[i * 3], positions.getX(i));
      assert.equal(rest[i * 3 + 1], positions.getY(i));
      assert.equal(rest[i * 3 + 2], positions.getZ(i));
    }

    for (const [t, envelope] of [[0.1, 0.4], [0.3, 1], [0.6, 0.5]]) {
      applySwish(positions, rest, t, envelope);
      const b = bounds(positions);
      // The net hangs from the rim (about y 3.04) down to about y 2.53; a swish only stretches it a little.
      assert(b.min[1] > before.min[1] - 0.2, `${tier}: swish pulled the net down to y=${b.min[1]}`);
      assert(b.max[0] - b.min[0] < (before.max[0] - before.min[0]) * 1.35, `${tier}: swish widened the net`);
    }

    // End of the swish restores the rest pose exactly.
    applySwish(positions, rest, 0, 0);
    const after = bounds(positions);
    for (let k = 0; k < 3; k += 1) {
      assert(Math.abs(after.min[k] - before.min[k]) < 1e-6 && Math.abs(after.max[k] - before.max[k]) < 1e-6, `${tier}: net did not return to rest`);
    }
    for (let i = 0; i < positions.count; i += 1) {
      assert(Math.abs(positions.getX(i) - rest[i * 3]) < 1e-6 && Math.abs(positions.getY(i) - rest[i * 3 + 1]) < 1e-6 && Math.abs(positions.getZ(i) - rest[i * 3 + 2]) < 1e-6);
    }
    // Writing positions must not clobber interleaved normals.
    const normalsAfter = net.geometry.getAttribute("normal");
    normalSample.forEach((n, i) => {
      assert(Math.abs(normalsAfter.getX(i) - n[0]) < 1e-6 && Math.abs(normalsAfter.getY(i) - n[1]) < 1e-6 && Math.abs(normalsAfter.getZ(i) - n[2]) < 1e-6, `${tier}: normal ${i} changed`);
    });
  });
}

test("Medium and Low hoop nets are interleaved, which is why the snapshot must use getX/getY/getZ", async () => {
  for (const tier of ["medium", "low"]) {
    const net = await loadNet(TIERS[tier]);
    assert(net.geometry.getAttribute("position").isInterleavedBufferAttribute, `${tier} Net positions interleaved`);
  }
});

test("CourtWorld snapshots the net rest pose through copyPackedPositions", () => {
  const source = readFileSync(new URL("../client/src/CourtWorld.tsx", import.meta.url), "utf8");
  assert.match(source, /copyPackedPositions\(positions\)/);
  assert.doesNotMatch(source, /positions\.array/);
});
