// The Docker export copies this module and its three dependencies into one
// content-addressed directory. Decoding here keeps WASM off the render thread.
import { MeshoptDecoder } from "../client/node_modules/meshoptimizer/meshopt_decoder.mjs";
import { read } from "../client/node_modules/three/examples/jsm/libs/ktx-parse.module.js";
import { ZSTDDecoder } from "../client/node_modules/three/examples/jsm/libs/zstddec.module.js";

const zstd = new ZSTDDecoder();

// The header describes replacements in the original GLB. Copy unchanged
// spans verbatim. The texture plugin supplies RGBA for the skipped PNG slots.
export async function unpack(bytes) {
  // Fetch may already have decoded Content-Encoding. Only inflate gzip bytes.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const end = 4 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
  const { size, spans } = JSON.parse(new TextDecoder().decode(bytes.subarray(4, end)));
  const glb = new Uint8Array(size);
  const images = {};
  let src = end, dst = 0;
  await MeshoptDecoder.ready;
  for (const [offset, length, packed, mode, stride] of spans) {
    const gap = offset - dst;
    glb.set(bytes.subarray(src, src + gap), dst);
    src += gap;
    const data = bytes.slice(src, src + packed);
    if (mode === "ktx2") {
      await zstd.init();
      const { pixelWidth: width, pixelHeight: height, levels } = read(data);
      const pixels = zstd.decode(levels[0].levelData, width * height * 4);
      if (pixels.length !== width * height * 4) throw Error("Incomplete texture");
      images[stride] = { width, height, pixels };
    } else {
      MeshoptDecoder.decodeGltfBuffer(glb.subarray(offset, offset + length), length / stride, stride, data, mode);
    }
    src += packed;
    dst = offset + length;
  }
  if (bytes.length - src !== size - dst) throw Error("Incomplete model");
  glb.set(bytes.subarray(src), dst);
  return { glb: glb.buffer, images };
}

if (typeof self !== "undefined") self.onmessage = async ({ data: { id, url } }) => {
  try {
    const response = await fetch(url);
    if (!response.ok) throw Error("Model unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const resources = performance.getEntriesByName?.(response.url, "resource") ?? [];
    const transfer = resources.at(-1)?.transferSize ?? 0;
    const start = performance.now();
    const result = await unpack(bytes);
    self.postMessage({ id, ...result, transfer, unpackMs: performance.now() - start }, [result.glb, ...Object.values(result.images).map(i => i.pixels.buffer)]);
  } catch {
    self.postMessage({ id, failed: true });
  }
};
