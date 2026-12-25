// Run after pack-models.mjs with Node 22.15+ and --experimental-strip-types.
// Smoke-test the generated decoder and Three's actual glTF parser without a GPU.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { loadPackedModel } from "../client/src/packedModels.ts";

const index = readFileSync("web/index.html", "utf8");
const manifest = JSON.parse(index.match(/__arenaModels=(.+?);<\/script>/)[1]);
const { unpack } = await import("../web" + manifest.worker);
globalThis.self = globalThis;
globalThis.createImageBitmap = async blob => {
  assert(blob.size > 0);
  return { width: 1, height: 1, close() {} };
};
globalThis.window = { location: { href: "http://localhost/" }, __arenaModels: manifest };
globalThis.Worker = class {
  async postMessage({ id, url }) {
    const data = await unpack(new Uint8Array(readFileSync("web" + url)));
    this.onmessage({ data: { id, ...data } });
  }
};

let textures = 0;
for (const path of Object.keys(manifest.models)) {
  const model = await loadPackedModel(path);
  assert(model, path);
  model.scene.traverse(object => {
    for (const material of [object.material].flat().filter(Boolean)) {
      for (const texture of Object.values(material)) {
        if (!texture?.isDataTexture) continue;
        textures++;
        const { width, height, data } = texture.image;
        assert.equal(data.length, 4 * width * height);
        assert.equal(texture.flipY, false);
      }
    }
  });
}
assert(textures > 0, "No lossless texture reached a material");
assert.equal(await loadPackedModel("/assets/not-in-manifest.glb"), undefined);
console.log("Verified packed model parsing and", textures, "texture bindings");
