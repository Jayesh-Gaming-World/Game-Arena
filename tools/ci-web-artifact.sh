#!/usr/bin/env bash
# Same-workflow build reuse. Do not use a mutable cross-revision build cache.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
mode="${1:-}"
dir="${2:-}"
if [[ "$mode" != pack && "$mode" != unpack ]] || [[ -z "$dir" ]]; then
  echo "Usage: $0 pack|unpack <artifact-directory>" >&2
  exit 2
fi
mkdir -p "$dir"
dir="$(cd "$dir" && pwd)"
if [[ "$dir" == "$root" || "$dir" == "$root/web" || "$dir" == "$root/web/"* ]]; then
  echo "Artifact must be kept outside the web output" >&2
  exit 2
fi
sha="$(git rev-parse HEAD)"
if [[ -n "${GITHUB_SHA:-}" && "$sha" != "$GITHUB_SHA" ]]; then
  echo "Checkout does not match GITHUB_SHA" >&2
  exit 1
fi
# Check both metadata and the HTML build ID before publishing or executing.
verify() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const expected = process.argv[1];
    const metadata = JSON.parse(readFileSync("web/build-info.json", "utf8"));
    const html = readFileSync("web/index.html", "utf8");
    if (metadata.revision !== expected || metadata.dirty !== false ||
        typeof metadata.id !== "string" || !metadata.id ||
        !html.includes(`<meta name="arena-build" content="${encodeURIComponent(metadata.id)}"`)) {
      throw new Error("Web artifact metadata or HTML does not match the clean candidate " + expected);
    }
    console.log("Verified web artifact for " + expected + " (" + metadata.id + ")");
  ' "$sha"
}
checksum() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}
if [[ "$mode" == pack ]]; then
  verify
  tar -cf "$dir/web.tar" web
  (cd "$dir" && checksum web.tar > web.tar.sha256)
else
  (cd "$dir" && checksum -c web.tar.sha256)
  # Refuse to blend a fresh artifact with stale files from another export.
  if [[ -e web || -L web ]]; then
    echo "Expected clean browser checkout with no existing web/ output" >&2
    exit 1
  fi
  tar -xf "$dir/web.tar" -C "$root"
  verify
fi
