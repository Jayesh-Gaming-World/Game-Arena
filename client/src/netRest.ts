import type * as THREE from "three";

// Snapshot a mesh's vertex positions as a tightly packed [x, y, z, ...] array.
//
// Medium and Low (Data Saver) copies of the models are written by gltf-transform, which
// interleaves each POSITION attribute with its NORMAL in one buffer (stride 24 bytes). Three's
// GLTFLoader then exposes the positions as an InterleavedBufferAttribute whose `.array` also
// holds the normals. Copying `.array` directly and reading it as packed xyz therefore mixes
// normals into the snapshot. getX/getY/getZ honour the interleaving, so this works for both
// tightly packed (High) and interleaved (Medium, Low) attributes.
export function copyPackedPositions(
  positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
): Float32Array {
  const packed = new Float32Array(positions.count * 3);
  for (let index = 0; index < positions.count; index += 1) {
    packed[index * 3] = positions.getX(index);
    packed[index * 3 + 1] = positions.getY(index);
    packed[index * 3 + 2] = positions.getZ(index);
  }
  return packed;
}
