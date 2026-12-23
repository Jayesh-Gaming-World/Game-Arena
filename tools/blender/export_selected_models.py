"""Export the chosen court set as game-ready glTF binaries."""

from __future__ import annotations

import os
import sys

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.dirname(__file__))

import build_model_options as models

OUT_DIR = os.path.join(ROOT, "client", "assets", "models")


def join_meshes(prefix: str, name: str) -> None:
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and obj.name.startswith(prefix)]
    if not meshes:
        return
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    bpy.context.active_object.name = name


def export_one(builder, filename: str, join_prefix: str | None = None, join_name: str | None = None) -> None:
    models.clear_scene()
    builder()
    if join_prefix and join_name:
        join_meshes(join_prefix, join_name)
    path = os.path.join(OUT_DIR, filename)
    models.export_glb(path)
    print(f"wrote {path}")


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    export_one(models.build_ball_classic, "ball.glb")
    export_one(models.build_hoop_classic, "hoop.glb", "Net", "Net")
    export_one(models.build_backboard_glass, "backboard.glb")
    export_one(models.build_court_maple, "court.glb")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"selected model export failed: {error}", file=sys.stderr)
        raise
