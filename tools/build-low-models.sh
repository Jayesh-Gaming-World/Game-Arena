#!/usr/bin/env bash
# Rebuilds the Low Quality (Data Saver) copies of the Blender models: 256px WebP textures
# (512px for the court paint) and simplified meshes. Node and material names are unchanged.
# Run from the repository root after changing a model: bash tools/build-low-models.sh
set -euo pipefail
src=client/assets/models
out=$src/low
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gt() { npx --yes @gltf-transform/cli@4 "$@" >"$work/log" 2>&1 || { cat "$work/log" >&2; exit 1; }; }
mkdir -p "$out"
for name in ball court hoop backboard bullseye-scene bullseye-dart bullseye-arm \
  galaxy-player galaxy-drone galaxy-boss galaxy-asteroids turbo-car turbo-traffic turbo-scenery \
  hyper-puck-table hyper-puck-mallet hyper-puck-puck cricket-bat cricket-ball cricket-wicket cricket-player; do
  size=256
  [ "$name" = court ] && size=512
  gt resize "$src/$name.glb" "$work/a.glb" --width $size --height $size
  gt weld "$work/a.glb" "$work/b.glb"
  gt simplify "$work/b.glb" "$work/c.glb" --ratio 0.3 --error 0.002
  gt webp "$work/c.glb" "$out/$name.glb" --quality 70
  echo "$name $(($(wc -c <"$src/$name.glb") / 1024))K -> $(($(wc -c <"$out/$name.glb") / 1024))K"
done
