import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

const root = process.argv[2] ?? "web";
for (const path of readdirSync(root, { recursive: true })) {
  if (!/^(assets|_expo\/static)\/.*\.(m?js|css|glb|bin|svg|json)$/.test(path)) continue;
  const file = join(root, path);
  const bytes = readFileSync(file);
  if (bytes.length < 1024) continue;
  const compressed = gzipSync(bytes, { level: 9 });
  if (compressed.length >= bytes.length) continue;
  if (!gunzipSync(compressed).equals(bytes)) throw Error("Invalid gzip: " + path);
  writeFileSync(file + ".gz", compressed);
}
