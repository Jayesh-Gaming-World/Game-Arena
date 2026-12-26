import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { assertNavUnchanged } from "./nav-screenshot.mjs";

const { PNG } = createRequire(new URL("../client/package.json", import.meta.url))("pngjs");

function strip(width = 940, height = 39) {
  const image = new PNG({ width, height });
  image.data.fill(Buffer.from([40, 32, 16, 255]));
  return image;
}

test("PNG compression and small color rounding differences are harmless", () => {
  const image = strip();
  const a = PNG.sync.write(image, { deflateLevel: 0 });
  const b = PNG.sync.write(image, { deflateLevel: 9 });
  assert.notEqual(a.length, b.length);
  assertNavUnchanged(a, b);
  for (let i = 0; i < image.data.length; i += 4) image.data[i] += 2;
  assertNavUnchanged(a, PNG.sync.write(image));
});

test("a one-pixel border crossing one button fails even on a wide bar", () => {
  const image = strip();
  const before = PNG.sync.write(image);
  const lastRow = 4 * image.width * (image.height - 1);
  image.data.fill(Buffer.from([51, 70, 91, 255]), lastRow, lastRow + 80 * 4);
  assert.throws(() => assertNavUnchanged(PNG.sync.write(image), before), /80 navigation pixels/);
});

test("different navigation dimensions fail before pixel comparison", () => {
  assert.throws(() => assertNavUnchanged(PNG.sync.write(strip()), PNG.sync.write(strip(939))), /dimensions/);
});
