#!/usr/bin/env bash
# Rebuilds the Medium copies of the Blender models and textures, which sit between the originals
# (High) and the Low (Data Saver) copies. Hero models keep most of their triangles; scenery and
# background models are simplified harder. Node and material names are unchanged.
# Run from the repository root after changing a model: bash tools/build-medium-models.sh
set -euo pipefail
src=client/assets/models
out=$src/medium
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gt() { npx --yes @gltf-transform/cli@4 "$@" >"$work/log" 2>&1 || { cat "$work/log" >&2; exit 1; }; }
mkdir -p "$out"
build() { # name, triangle ratio, texture size
  gt resize "$src/$1.glb" "$work/a.glb" --width "$3" --height "$3"
  gt weld "$work/a.glb" "$work/b.glb"
  gt simplify "$work/b.glb" "$work/c.glb" --ratio "$2" --error 0.001
  gt webp "$work/c.glb" "$out/$1.glb" --quality 82
  echo "$1 $(($(wc -c <"$src/$1.glb") / 1024))K -> $(($(wc -c <"$out/$1.glb") / 1024))K"
}
# Hero and foreground models.
for name in ball hoop backboard bullseye-dart bullseye-arm galaxy-player turbo-car \
  hyper-puck-mallet hyper-puck-puck cricket-bat cricket-ball cricket-wicket cricket-player \
  penalty-ball strike-zone-ball strike-zone-pin; do
  build "$name" 0.7 512
done
build court 0.7 1024
build bullseye-scene 0.6 1024
# Scenery, crowds and opponents.
for name in galaxy-drone galaxy-boss galaxy-asteroids turbo-traffic turbo-scenery hyper-puck-table \
  hyper-puck-arch cricket-rope cricket-floodlight penalty-goal penalty-players penalty-stadium strike-zone-alley; do
  build "$name" 0.45 512
done
