"""Render the chosen ball, hoop, backboard, and court together."""

from __future__ import annotations

import os
import sys

import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from build_model_options import (  # noqa: E402
    BALL_RADIUS,
    PREVIEW_DIR,
    build_backboard_glass,
    build_ball_classic,
    build_court_maple,
    build_hoop_classic,
    clear_scene,
    game_point,
)

HOOP_Z = 12.2
BALL_POS = (0.85, 1.05, 1.35)
OUTPUT = os.path.join(PREVIEW_DIR, "selected-set.png")


def move_new_objects(before: set[str], dx: float, dy: float, dz: float) -> None:
    offset = game_point(dx, dy, dz) - game_point(0.0, 0.0, 0.0)
    for obj in bpy.context.scene.objects:
        if obj.name not in before:
            obj.location += offset


def setup_scene_preview() -> None:
    world = bpy.data.worlds.new("SelectedWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs[0].default_value = (0.08, 0.11, 0.16, 1.0)
    background.inputs[1].default_value = 0.7

    key_data = bpy.data.lights.new("Key", "AREA")
    key_data.energy = 2200
    key_data.size = 8
    key = bpy.data.objects.new("Key", key_data)
    bpy.context.collection.objects.link(key)
    key.location = (4.5, -6.0, 8.5)

    fill_data = bpy.data.lights.new("Fill", "AREA")
    fill_data.energy = 700
    fill_data.size = 10
    fill = bpy.data.objects.new("Fill", fill_data)
    bpy.context.collection.objects.link(fill)
    fill.location = (-5.0, -2.0, 5.5)

    rim_data = bpy.data.lights.new("Rim", "AREA")
    rim_data.energy = 500
    rim_data.size = 3
    rim = bpy.data.objects.new("Rim", rim_data)
    bpy.context.collection.objects.link(rim)
    rim.location = (0.4, -10.4, 4.2)

    cam_data = bpy.data.cameras.new("SelectedCam")
    cam_data.lens = 32
    cam = bpy.data.objects.new("SelectedCam", cam_data)
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam.location = (2.15, 4.35, 2.35)
    look = Vector((0.15, -10.6, 1.85))
    cam.rotation_euler = (look - cam.location).to_track_quat("-Z", "Y").to_euler()

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = OUTPUT


def main() -> None:
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    clear_scene()
    build_court_maple()

    before = {obj.name for obj in bpy.context.scene.objects}
    build_hoop_classic()
    move_new_objects(before, 0.0, 0.0, HOOP_Z)

    before = {obj.name for obj in bpy.context.scene.objects}
    build_backboard_glass()
    move_new_objects(before, 0.0, 0.0, HOOP_Z)

    before = {obj.name for obj in bpy.context.scene.objects}
    build_ball_classic()
    move_new_objects(before, *BALL_POS)

    setup_scene_preview()
    bpy.ops.render.render(write_still=True)
    print(f"wrote {OUTPUT}")
    print(f"ball radius {BALL_RADIUS}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"selected preview failed: {error}", file=sys.stderr)
        raise
