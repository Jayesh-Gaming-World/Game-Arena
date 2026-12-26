import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");

// Ignore minor compositing noise, with an absolute cap so a wider screenshot
// cannot hide a one-pixel line crossing even a single navigation button.
const channelTolerance = 16;
const maxChangedPixels = 16;

export function assertNavUnchanged(visible, reference, context = "Panel") {
  const a = PNG.sync.read(visible);
  const b = PNG.sync.read(reference);
  assert.deepEqual([a.width, a.height], [b.width, b.height], context + " changed navigation dimensions");
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = i; c < i + 4; c++) {
      if (Math.abs(a.data[c] - b.data[c]) > channelTolerance) {
        changed++;
        break;
      }
    }
  }
  assert.ok(changed <= maxChangedPixels, context + " changed " + changed + " navigation pixels");
}
