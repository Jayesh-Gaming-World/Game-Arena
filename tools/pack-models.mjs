import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { constants, gzipSync, zstdCompressSync } from "node:zlib";
import { MeshoptEncoder } from "../client/node_modules/meshoptimizer/meshopt_encoder.js";
import { PNG } from "../client/node_modules/pngjs/lib/png.js";
import * as k from "../client/node_modules/three/examples/jsm/libs/ktx-parse.module.js";
import { unpack } from "./model-worker.mjs";

const hash = data => createHash("sha256").update(data).digest("hex").slice(0, 20);
const gzipSize = data => gzipSync(data, { level: 9 }).length;

// Lossless RGBA8 only. Leave JPEG, profiled images and higher bit depths alone.
function texture(source) {
  if (source[24] !== 8 || ![2, 6].includes(source[25]) || source.includes("iCCP")) return;
  const { width, height, data } = PNG.sync.read(source);
  const levelData = zstdCompressSync(data, { params: { [constants.ZSTD_c_compressionLevel]: 12 } });
  if (levelData.length + 256 >= source.length) return;
  const container = k.createDefaultContainer();
  Object.assign(container, {
    vkFormat: k.VK_FORMAT_R8G8B8A8_UNORM, pixelWidth: width, pixelHeight: height,
    levelCount: 1, supercompressionScheme: k.KHR_SUPERCOMPRESSION_ZSTD,
    levels: [{ levelData, uncompressedByteLength: data.length }],
  });
  const dfd = container.dataFormatDescriptor[0];
  dfd.colorModel = k.KHR_DF_MODEL_RGBSDA;
  dfd.transferFunction = k.KHR_DF_TRANSFER_LINEAR;
  dfd.bytesPlane[0] = 4;
  dfd.samples = [0, 1, 2, 15].map((channelType, i) => ({
    channelType, bitOffset: i * 8, bitLength: 7, samplePosition: [0,0,0,0], sampleLower: 0, sampleUpper: 255,
  }));
  return { encoded: k.write(container), data };
}

async function pack(source) {
  const n = source.readUInt32LE(12);
  const json = JSON.parse(source.subarray(20, 20 + n));
  const spans = [], chunks = [], expected = new Map();
  const views = json.bufferViews.map((v, i) => ({ ...v, i, offset: 28 + n + (v.byteOffset || 0) }));
  let cursor = 0;
  for (const { i, offset, byteLength: length, byteStride } of views.sort((a,b) => a.offset - b.offset)) {
    if (length < 4096 || offset < cursor) continue;
    const raw = source.subarray(offset, offset + length);
    const image = json.images?.findIndex(img => img.bufferView === i && img.mimeType === "image/png") ?? -1;
    let encoded, mode, stride;
    if (image >= 0) {
      const result = texture(raw);
      if (!result) continue;
      encoded = result.encoded;
      expected.set(image, result.data);
      mode = "ktx2";
      stride = image;
    } else {
      const a = json.accessors.find(a => a.bufferView === i);
      if (!a || a.byteOffset || a.sparse) continue;
      stride = byteStride || length / a.count;
      if (a.count * stride !== length || !Number.isInteger(stride)) continue;
      mode = a.type === "SCALAR" && [5123,5125].includes(a.componentType) ? "INDICES" : "ATTRIBUTES";
      if (mode === "ATTRIBUTES" ? stride % 4 || stride > 256 : ![2,4].includes(stride)) continue;
      encoded = MeshoptEncoder.encodeGltfBuffer(raw, a.count, stride, mode);
      if (gzipSize(encoded) >= gzipSize(raw)) continue;
    }
    spans.push([offset, length, encoded.length, mode, stride]);
    chunks.push(source.subarray(cursor, offset), encoded);
    cursor = offset + length;
  }
  if (!spans.length) return;
  const header = Buffer.from(JSON.stringify({ size: source.length, spans }));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(header.length);
  const packed = Buffer.concat([prefix, header, ...chunks, source.subarray(cursor)]);
  // Run the actual browser decoder at build time and compare every byte.
  const { glb, images } = await unpack(new Uint8Array(packed));
  const restored = Buffer.from(glb);
  for (const [offset, length, , mode, image] of spans) {
    if (mode !== "ktx2") continue;
    assert(expected.get(image).equals(images[image].pixels));
    source.copy(restored, offset, offset, offset + length);
  }
  assert(source.equals(restored), "Meshopt round trip failed");
  return { packed, textures: expected.size };
}

const root = process.argv[2] ?? "web";
const manifest = { models: {} };
const modules = new Map();
const worker = readFileSync(new URL("./model-worker.mjs", import.meta.url), "utf8")
  .replace(/from "(\.\.\/client\/node_modules\/[^"]+)"/g, (_, path) => {
    modules.set(basename(path), readFileSync(new URL(path, import.meta.url)));
    return 'from "./' + basename(path) + '"';
  });
modules.set("worker.mjs", Buffer.from(worker));
const dir = "assets/packed/" + hash(Buffer.concat([...modules.values()]));
mkdirSync(join(root, dir), { recursive: true });
for (const [name, bytes] of modules) writeFileSync(join(root, dir, name), bytes);
manifest.worker = "/" + dir + "/worker.mjs";
await MeshoptEncoder.ready;
let before = 0, after = 0, textures = 0;
for (const path of readdirSync(join(root, "assets"), { recursive: true })) {
  if (!path.endsWith(".glb") || /\/(low|medium)\//.test(path)) continue;
  const source = readFileSync(join(root, "assets", path));
  const result = await pack(source);
  const original = gzipSize(source);
  before += original;
  const bytes = result && gzipSize(result.packed);
  if (!result || bytes >= original * 0.98) {
    after += original;
    continue;
  }
  // Vercel serves static files directly. Docker negotiates gzip through FastAPI.
  const payload = process.env.VERCEL === "1" ? gzipSync(result.packed, { level: 9 }) : result.packed;
  const dest = dir + "/" + hash(payload) + ".bin";
  writeFileSync(join(root, dest), payload);
  manifest.models["/assets/" + path] = "/" + dest;
  after += bytes;
  textures += result.textures;
}
const index = join(root, "index.html");
writeFileSync(index, readFileSync(index, "utf8").replace("</head>",
  '<script>window.__arenaModels=' + JSON.stringify(manifest).replaceAll("<", "\\u003c") + ';</script></head>'));
console.log({ before, after, textures, models: Object.keys(manifest.models).length });
