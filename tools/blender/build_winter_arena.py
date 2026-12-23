"""Render realistic Game Arena winter decorations in Blender.

Writes PNG assets into client/assets/winter/. Ornaments, icicles, garland,
and snowflakes use a transparent film. The wood wall is an opaque backdrop.
"""

from __future__ import annotations

import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "client", "assets", "winter")


def argv_after_dash() -> list[str]:
    if "--" in sys.argv:
        return sys.argv[sys.argv.index("--") + 1 :]
    return []


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (
        bpy.data.meshes,
        bpy.data.curves,
        bpy.data.materials,
        bpy.data.images,
        bpy.data.lights,
        bpy.data.cameras,
        bpy.data.worlds,
    ):
        for item in list(block):
            block.remove(item)


def socket_set(node, name: str, value) -> None:
    if name not in node.inputs:
        return
    inp = node.inputs[name]
    if isinstance(value, tuple) and len(value) == 3 and inp.type == "RGBA":
        inp.default_value = (*value, 1.0)
    else:
        inp.default_value = value


def principled(name: str, **kwargs):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    mapping = {
        "color": "Base Color",
        "roughness": "Roughness",
        "metallic": "Metallic",
        "transmission": "Transmission Weight",
        "ior": "IOR",
        "alpha": "Alpha",
        "emission": "Emission Color",
        "emission_strength": "Emission Strength",
        "coat": "Coat Weight",
        "coat_roughness": "Coat Roughness",
        "specular": "Specular IOR Level",
        "subsurface": "Subsurface Weight",
    }
    for key, value in kwargs.items():
        socket_set(bsdf, mapping[key], value)
    if kwargs.get("subsurface", 0) > 0 and "Subsurface Radius" in bsdf.inputs:
        bsdf.inputs["Subsurface Radius"].default_value = (1.0, 0.4, 0.25)
    if kwargs.get("transmission", 0) > 0 or kwargs.get("alpha", 1) < 1:
        mat.blend_method = "HASHED"
        if hasattr(mat, "use_screen_refraction"):
            mat.use_screen_refraction = True
        if hasattr(mat, "use_transparent_shadow"):
            mat.use_transparent_shadow = True
    return mat


def glass_volume(mat, color: tuple[float, float, float], density: float) -> None:
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    output = nodes.get("Material Output")
    volume = nodes.new("ShaderNodeVolumeAbsorption")
    volume.inputs["Color"].default_value = (*color, 1.0)
    volume.inputs["Density"].default_value = density
    links.new(volume.outputs["Volume"], output.inputs["Volume"])


def assign(obj, mat) -> None:
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def shade_smooth(obj) -> None:
    mesh = obj.data
    if hasattr(mesh, "shade_smooth"):
        mesh.shade_smooth()
        return
    for polygon in mesh.polygons:
        polygon.use_smooth = True


def apply_scale(obj) -> None:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.select_set(False)


def enable_cpu() -> None:
    # Metal Cycles hung on this machine during the first 3D pass, so stay on CPU.
    bpy.context.scene.cycles.device = "CPU"


def setup_render(width: int, height: int, transparent: bool, samples: int = 64) -> None:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 16
    scene.cycles.transmission_bounces = 16
    scene.cycles.transparent_max_bounces = 16
    scene.cycles.glossy_bounces = 8
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = transparent
    if hasattr(scene.cycles, "film_transparent_glass"):
        scene.cycles.film_transparent_glass = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    scene.render.filepath = ""
    world = bpy.data.worlds.new("WinterWorld")
    scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    if transparent:
        background.inputs[0].default_value = (0.42, 0.36, 0.3, 1.0)
        background.inputs[1].default_value = 0.9
    else:
        background.inputs[0].default_value = (0.05, 0.025, 0.012, 1.0)
        background.inputs[1].default_value = 0.22
    enable_cpu()


def add_camera(location: tuple[float, float, float], look_at: tuple[float, float, float], ortho: float | None = None) -> None:
    cam_data = bpy.data.cameras.new("Camera")
    if ortho is not None:
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = ortho
    else:
        cam_data.lens = 50
    cam = bpy.data.objects.new("Camera", cam_data)
    bpy.context.collection.objects.link(cam)
    cam.location = location
    direction = Vector(look_at) - Vector(location)
    if abs(direction.y) >= abs(direction.x) and abs(direction.y) >= abs(direction.z):
        cam.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    else:
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam


def add_light(
    name: str,
    kind: str,
    location: tuple[float, float, float],
    energy: float,
    size: float = 2.0,
    color=(1.0, 0.92, 0.8),
    rotation: tuple[float, float, float] | None = None,
    hide_glossy: bool = False,
):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = color
    if kind == "AREA":
        data.size = size
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    if rotation is not None:
        obj.rotation_euler = rotation
    elif kind == "AREA":
        obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    if hide_glossy:
        obj.visible_glossy = False
        if hasattr(obj, "visible_transmission"):
            obj.visible_transmission = True
    return obj


def render_to(path: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print(f"Wrote {path}", flush=True)


def wood_material(name: str, color: tuple[float, float, float], seed: float = 0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")

    coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (1.4, 1.0, 0.18)
    mapping.inputs["Location"].default_value = (seed * 3.7, seed * 1.9, seed * 0.4)
    links.new(coord.outputs["Object"], mapping.inputs["Vector"])

    wave = nodes.new("ShaderNodeTexWave")
    wave.wave_type = "BANDS"
    wave.bands_direction = "X"
    wave.inputs["Scale"].default_value = 4.8
    wave.inputs["Distortion"].default_value = 6.4
    wave.inputs["Detail"].default_value = 6.0
    wave.inputs["Detail Scale"].default_value = 1.4
    links.new(mapping.outputs["Vector"], wave.inputs["Vector"])

    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 18.0
    noise.inputs["Detail"].default_value = 12.0
    noise.inputs["Roughness"].default_value = 0.55
    links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

    knots = nodes.new("ShaderNodeTexVoronoi")
    knots.feature = "F1"
    knots.inputs["Scale"].default_value = 7.5
    links.new(mapping.outputs["Vector"], knots.inputs["Vector"])

    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.18
    ramp.color_ramp.elements[0].color = (color[0] * 0.28, color[1] * 0.24, color[2] * 0.2, 1)
    ramp.color_ramp.elements[1].position = 0.78
    ramp.color_ramp.elements[1].color = (min(color[0] * 1.18, 1), min(color[1] * 1.12, 1), min(color[2] * 1.05, 1), 1)
    links.new(wave.outputs["Fac"], ramp.inputs["Fac"])

    mix = nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["Factor"].default_value = 0.28
    links.new(ramp.outputs["Color"], mix.inputs["A"])
    noise_ramp = nodes.new("ShaderNodeValToRGB")
    noise_ramp.color_ramp.elements[0].color = (color[0] * 0.55, color[1] * 0.48, color[2] * 0.4, 1)
    noise_ramp.color_ramp.elements[1].color = (*color, 1)
    links.new(noise.outputs["Fac"], noise_ramp.inputs["Fac"])
    links.new(noise_ramp.outputs["Color"], mix.inputs["B"])

    knot_mix = nodes.new("ShaderNodeMix")
    knot_mix.data_type = "RGBA"
    knot_ramp = nodes.new("ShaderNodeValToRGB")
    knot_ramp.color_ramp.elements[0].position = 0.0
    knot_ramp.color_ramp.elements[0].color = (1, 1, 1, 1)
    knot_ramp.color_ramp.elements[1].position = 0.12
    knot_ramp.color_ramp.elements[1].color = (0, 0, 0, 1)
    links.new(knots.outputs["Distance"], knot_ramp.inputs["Fac"])
    links.new(knot_ramp.outputs["Color"], knot_mix.inputs["Factor"])
    links.new(mix.outputs["Result"], knot_mix.inputs["A"])
    dark = nodes.new("ShaderNodeRGB")
    dark.outputs[0].default_value = (color[0] * 0.22, color[1] * 0.16, color[2] * 0.12, 1)
    links.new(dark.outputs[0], knot_mix.inputs["B"])
    links.new(knot_mix.outputs["Result"], bsdf.inputs["Base Color"])

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.18
    bump.inputs["Distance"].default_value = 0.04
    links.new(wave.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    bsdf.inputs["Roughness"].default_value = 0.48
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.08
        bsdf.inputs["Coat Roughness"].default_value = 0.35
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.35
    return mat


def snow_material(name: str = "Snow"):
    mat = principled(
        name,
        color=(0.93, 0.96, 1.0),
        roughness=0.62,
        subsurface=0.35,
        coat=0.12,
        coat_roughness=0.4,
    )
    return mat


def ice_material(name: str, density: float = 0.55):
    mat = principled(
        name,
        color=(0.78, 0.9, 1.0),
        roughness=0.03,
        transmission=0.82,
        ior=1.31,
        coat=0.85,
        coat_roughness=0.02,
        emission=(0.72, 0.86, 1.0),
        emission_strength=0.35,
    )
    glass_volume(mat, (0.62, 0.82, 0.98), density * 0.7)
    return mat


def build_wood_wall() -> None:
    clear_scene()
    setup_render(1920, 1200, transparent=False, samples=48)
    colors = [
        (0.28, 0.145, 0.065),
        (0.23, 0.115, 0.05),
        (0.32, 0.165, 0.072),
        (0.20, 0.10, 0.042),
        (0.29, 0.15, 0.068),
        (0.24, 0.12, 0.052),
        (0.27, 0.138, 0.06),
        (0.21, 0.105, 0.045),
    ]

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.18, 0.0))
    back = bpy.context.active_object
    back.name = "Backing"
    back.scale = (12.4, 0.08, 8.0)
    apply_scale(back)
    assign(back, wood_material("BackingWood", (0.14, 0.07, 0.03), 0.2))

    plank_count = 16
    plank_w = 0.72
    start_x = -((plank_count - 1) * plank_w) / 2
    for index in range(plank_count):
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(start_x + index * plank_w, 0.0, 0.0))
        plank = bpy.context.active_object
        plank.name = f"Plank{index}"
        plank.scale = (0.348, 0.16, 7.6)
        apply_scale(plank)
        assign(plank, wood_material(f"Wood{index}", colors[index % len(colors)], index * 0.37))
        bevel = plank.modifiers.new("Bevel", "BEVEL")
        bevel.width = 0.01
        bevel.segments = 3

    seam = principled("PlankSeam", color=(0.04, 0.02, 0.01), roughness=0.82)
    for index in range(plank_count - 1):
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(start_x + plank_w * 0.5 + index * plank_w, -0.09, 0.0))
        gap = bpy.context.active_object
        gap.scale = (0.016, 0.05, 7.6)
        apply_scale(gap)
        assign(gap, seam)

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, -0.1, 3.55))
    roof = bpy.context.active_object
    roof.name = "RoofBeam"
    roof.scale = (12.5, 0.28, 0.32)
    apply_scale(roof)
    assign(roof, wood_material("RoofWood", (0.11, 0.055, 0.024), 1.4))
    bevel = roof.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.02
    bevel.segments = 3

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, -0.16, 3.72))
    snow = bpy.context.active_object
    snow.name = "RoofSnow"
    snow.scale = (12.55, 0.3, 0.12)
    apply_scale(snow)
    assign(snow, snow_material("RoofSnowMat"))
    subdiv = snow.modifiers.new("Soft", "SUBSURF")
    subdiv.levels = 2
    subdiv.render_levels = 2
    displace = snow.modifiers.new("Drift", "DISPLACE")
    tex = bpy.data.textures.new("SnowDrift", "CLOUDS")
    tex.noise_scale = 0.55
    displace.texture = tex
    displace.strength = 0.08

    add_light("WarmKey", "AREA", (0.0, -6.4, 0.15), 640, 14.0, (1.0, 0.78, 0.5))
    add_light("Fill", "AREA", (-4.2, -5.6, 0.4), 180, 8.0, (0.78, 0.84, 0.95))
    add_light("Top", "AREA", (0.0, -5.2, 2.8), 160, 10.0, (1.0, 0.9, 0.74))
    add_light("Hearth", "AREA", (4.6, -4.4, -1.8), 220, 4.5, (1.0, 0.52, 0.22))
    add_light("Lantern", "POINT", (4.8, -2.4, -2.2), 140, color=(1.0, 0.62, 0.28))
    add_camera((0.0, -8.2, 0.22), (0.0, 0.0, 0.22), ortho=12.0)
    render_to(os.path.join(OUT_DIR, "wood-wall.png"))


def make_glitter_glass(name: str, glass_color: tuple[float, float, float]):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*glass_color, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.02
    bsdf.inputs["Transmission Weight"].default_value = 1.0
    bsdf.inputs["IOR"].default_value = 1.5
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.85
        bsdf.inputs["Coat Roughness"].default_value = 0.03
    glass_volume(mat, glass_color, 0.48)
    mat.blend_method = "HASHED"
    if hasattr(mat, "use_screen_refraction"):
        mat.use_screen_refraction = True

    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 180.0
    noise.inputs["Detail"].default_value = 8.0
    noise.inputs["Roughness"].default_value = 0.45
    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.62
    ramp.color_ramp.elements[0].color = (0, 0, 0, 1)
    ramp.color_ramp.elements[1].position = 0.78
    ramp.color_ramp.elements[1].color = (1, 1, 1, 1)
    links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.12
    bump.inputs["Distance"].default_value = 0.01
    links.new(ramp.outputs["Color"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def build_ornament(name: str, glass_color: tuple[float, float, float]) -> None:
    clear_scene()
    setup_render(512, 640, transparent=True, samples=96)

    glass = make_glitter_glass(f"{name}Glass", glass_color)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=48, radius=1.0, location=(0.0, 0.0, 0.0))
    ball = bpy.context.active_object
    ball.name = "GlassBall"
    shade_smooth(ball)
    assign(ball, glass)
    solid = ball.modifiers.new("Shell", "SOLIDIFY")
    solid.thickness = 0.045
    solid.offset = 1.0

    glow = principled(
        f"{name}Glow",
        color=(1.0, 0.82, 0.42),
        emission=(1.0, 0.72, 0.28),
        emission_strength=68.0,
        roughness=0.2,
    )
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=0.22, location=(0.0, 0.0, -0.02))
    bulb = bpy.context.active_object
    bulb.name = "InnerLight"
    shade_smooth(bulb)
    assign(bulb, glow)

    filament = principled(
        f"{name}Filament",
        color=(1.0, 0.9, 0.55),
        emission=(1.0, 0.84, 0.4),
        emission_strength=40.0,
        roughness=0.3,
    )
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.012, depth=0.16, location=(0.0, 0.0, 0.02))
    wire = bpy.context.active_object
    assign(wire, filament)

    metal = principled(f"{name}Cap", color=(0.86, 0.66, 0.24), roughness=0.18, metallic=1.0)
    bpy.ops.mesh.primitive_cone_add(vertices=32, radius1=0.28, radius2=0.2, depth=0.16, location=(0.0, 0.0, 1.02))
    cap = bpy.context.active_object
    cap.name = "Cap"
    shade_smooth(cap)
    assign(cap, metal)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.2, depth=0.08, location=(0.0, 0.0, 1.12))
    neck = bpy.context.active_object
    shade_smooth(neck)
    assign(neck, metal)

    bpy.ops.mesh.primitive_torus_add(major_radius=0.11, minor_radius=0.022, major_segments=32, minor_segments=12, location=(0.0, 0.0, 1.26))
    loop = bpy.context.active_object
    loop.name = "Loop"
    loop.rotation_euler = (math.radians(90), 0.0, 0.0)
    shade_smooth(loop)
    assign(loop, metal)

    string = principled(f"{name}String", color=(0.55, 0.42, 0.18), roughness=0.4, metallic=0.55)
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.01, depth=0.85, location=(0.0, 0.0, 1.72))
    cord = bpy.context.active_object
    assign(cord, string)

    add_light("Key", "POINT", (2.2, -2.6, 1.5), 90, color=(1.0, 0.94, 0.86), hide_glossy=True)
    add_light("Rim", "POINT", (-2.1, 1.6, 1.0), 70, color=(0.7, 0.82, 1.0), hide_glossy=True)
    add_light("Fill", "POINT", (0.0, -3.0, -0.4), 40, color=(1.0, 0.88, 0.72), hide_glossy=True)
    add_light("Warm", "POINT", (0.0, 0.0, 0.0), 48, color=(1.0, 0.74, 0.34), hide_glossy=True)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.06, location=(1.35, -2.0, 1.25))
    highlight = bpy.context.active_object
    highlight.name = "HighlightCard"
    assign(highlight, principled("Highlight", color=(1, 1, 1), emission=(1, 0.98, 0.94), emission_strength=18.0, roughness=1.0))
    highlight.visible_camera = False
    highlight.visible_shadow = False
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.04, location=(-1.2, -1.8, 0.7))
    highlight2 = bpy.context.active_object
    highlight2.name = "HighlightCard2"
    assign(highlight2, principled("Highlight2", color=(1, 1, 1), emission=(0.85, 0.92, 1.0), emission_strength=10.0, roughness=1.0))
    highlight2.visible_camera = False
    highlight2.visible_shadow = False
    add_camera((0.0, -4.6, 0.32), (0.0, 0.0, 0.32), ortho=3.55)
    render_to(os.path.join(OUT_DIR, f"ornament-{name}.png"))


def make_icicle_mesh(name: str, length: float, radius: float, rng: random.Random):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    rings = 18
    segs = 16
    verts_grid = []
    for ring in range(rings):
        t = ring / (rings - 1)
        taper = (1.0 - t) ** 0.72
        z = -length * t
        wobble = 0.012 * math.sin(t * 9.0 + rng.random() * 4)
        ring_verts = []
        for seg in range(segs):
            ang = (seg / segs) * math.tau
            ridge = 1.0 + 0.08 * math.sin(ang * 3 + t * 5) + rng.uniform(-0.03, 0.03)
            r = max(radius * taper * ridge, 0.012)
            ring_verts.append(bm.verts.new((math.cos(ang) * r + wobble, math.sin(ang) * r * 0.86, z)))
        verts_grid.append(ring_verts)
    bm.verts.ensure_lookup_table()
    for ring in range(rings - 1):
        for seg in range(segs):
            a = verts_grid[ring][seg]
            b = verts_grid[ring][(seg + 1) % segs]
            c = verts_grid[ring + 1][(seg + 1) % segs]
            d = verts_grid[ring + 1][seg]
            bm.faces.new((a, b, c, d))
    tip = bm.verts.new((0.0, 0.0, -length - 0.03))
    last = verts_grid[-1]
    for seg in range(segs):
        bm.faces.new((last[seg], last[(seg + 1) % segs], tip))
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    shade_smooth(obj)
    subdiv = obj.modifiers.new("Smooth", "SUBSURF")
    subdiv.levels = 1
    subdiv.render_levels = 2
    return obj


def build_icicles() -> None:
    clear_scene()
    setup_render(2000, 620, transparent=True, samples=72)
    ice = ice_material("Ice", 0.35)
    wood = wood_material("LedgeWood", (0.12, 0.06, 0.025), 2.1)
    snow = snow_material("LedgeSnow")
    rng = random.Random(11)

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.04, 2.05))
    ledge = bpy.context.active_object
    ledge.scale = (18.6, 0.28, 0.2)
    apply_scale(ledge)
    assign(ledge, wood)
    bevel = ledge.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.02
    bevel.segments = 2

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, -0.02, 2.24))
    snowcap = bpy.context.active_object
    snowcap.scale = (18.7, 0.34, 0.14)
    apply_scale(snowcap)
    assign(snowcap, snow)
    subdiv = snowcap.modifiers.new("Soft", "SUBSURF")
    subdiv.levels = 2
    subdiv.render_levels = 2
    displace = snowcap.modifiers.new("Drift", "DISPLACE")
    tex = bpy.data.textures.new("IcicleSnow", "CLOUDS")
    tex.noise_scale = 0.4
    displace.texture = tex
    displace.strength = 0.07

    count = 34
    for index in range(count):
        x = -8.15 + index * 0.49 + rng.uniform(-0.04, 0.04)
        length = 1.15 + rng.random() * 1.55
        radius = 0.09 + rng.random() * 0.07
        icicle = make_icicle_mesh(f"Icicle{index}", length, radius, rng)
        icicle.location = (x, rng.uniform(-0.04, 0.04), 1.88)
        icicle.rotation_euler = (
            math.radians(rng.uniform(-3.5, 3.5)),
            math.radians(rng.uniform(-4.0, 4.0)),
            math.radians(rng.uniform(-8, 8)),
        )
        assign(icicle, ice)

        bpy.ops.mesh.primitive_uv_sphere_add(radius=radius * 1.15, location=(x, 0.0, 1.9))
        drip = bpy.context.active_object
        drip.scale = (1.15, 0.85, 0.42)
        shade_smooth(drip)
        assign(drip, ice)

        if rng.random() > 0.45:
            bpy.ops.mesh.primitive_uv_sphere_add(radius=radius * 0.55, location=(x, -0.02, 2.08))
            cap = bpy.context.active_object
            cap.scale = (1.3, 1.0, 0.45)
            shade_smooth(cap)
            assign(cap, snow)

    add_light("Key", "AREA", (0.0, -4.2, 1.8), 420, 8.0, (0.9, 0.95, 1.0))
    add_light("Warm", "AREA", (5.0, -2.6, 0.1), 180, 3.4, (1.0, 0.72, 0.42))
    add_light("Rim", "AREA", (0.0, 2.6, 1.0), 260, 6.0, (0.75, 0.88, 1.0))
    add_light("Back", "AREA", (0.0, 3.2, 0.6), 180, 8.0, (0.82, 0.92, 1.0), rotation=(math.radians(-90.0), 0.0, 0.0))
    add_camera((0.0, -7.4, 0.42), (0.0, 0.0, 0.42), ortho=17.6)
    render_to(os.path.join(OUT_DIR, "icicles.png"))


def add_needle(location, rotation, length: float, mat) -> None:
    bpy.ops.mesh.primitive_cone_add(vertices=5, radius1=0.012, radius2=0.002, depth=length, location=location)
    needle = bpy.context.active_object
    needle.rotation_euler = rotation
    assign(needle, mat)


def build_garland() -> None:
    clear_scene()
    setup_render(2000, 320, transparent=True, samples=56)
    pine = principled("Pine", color=(0.08, 0.34, 0.1), roughness=0.52, subsurface=0.18)
    dark_pine = principled("DarkPine", color=(0.04, 0.2, 0.06), roughness=0.64, subsurface=0.1)
    bulb_colors = [
        (0.95, 0.12, 0.08),
        (0.12, 0.72, 0.18),
        (0.12, 0.32, 0.95),
        (1.0, 0.72, 0.18),
        (0.95, 0.28, 0.08),
        (0.18, 0.55, 0.95),
    ]
    rng = random.Random(4)

    curve = bpy.data.curves.new("GarlandCurve", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.07
    curve.bevel_resolution = 4
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(12)
    for index, point in enumerate(spline.bezier_points):
        x = -8.6 + index * 1.43
        z = 0.12 * math.sin(index * 0.9)
        point.co = (x, 0.0, z)
        point.handle_left_type = "AUTO"
        point.handle_right_type = "AUTO"
    garland = bpy.data.objects.new("Garland", curve)
    bpy.context.collection.objects.link(garland)
    assign(garland, dark_pine)

    for index in range(210):
        x = -8.5 + index * 0.081
        z = 0.12 * math.sin(index * 0.16)
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.09, location=(x, 0.0, z))
        core = bpy.context.active_object
        core.scale = (1.15, 0.7, 0.85)
        shade_smooth(core)
        assign(core, dark_pine if index % 2 == 0 else pine)
        needles = 20
        for needle_index in range(needles):
            angle = (needle_index / needles) * math.tau + rng.uniform(-0.14, 0.14)
            tilt = rng.uniform(0.45, 1.2)
            length = rng.uniform(0.32, 0.52)
            loc = (
                x + 0.04 * math.cos(angle),
                0.03 * math.sin(angle * 1.7),
                z + 0.06 * math.sin(angle),
            )
            rot = (
                math.radians(90) - tilt * 0.55,
                angle,
                rng.uniform(0, math.tau),
            )
            add_needle(loc, rot, length, dark_pine if needle_index % 2 == 0 else pine)

    wire_mat = principled("LightWire", color=(0.08, 0.07, 0.05), roughness=0.45)
    wire_curve = bpy.data.curves.new("LightWire", "CURVE")
    wire_curve.dimensions = "3D"
    wire_curve.bevel_depth = 0.008
    wire_spline = wire_curve.splines.new("BEZIER")
    wire_spline.bezier_points.add(24)
    for index, point in enumerate(wire_spline.bezier_points):
        x = -8.2 + index * 0.68
        z = 0.12 * math.sin(index * 0.55) - 0.18 - 0.04 * abs(math.sin(index * 1.3))
        point.co = (x, -0.12, z)
        point.handle_left_type = "AUTO"
        point.handle_right_type = "AUTO"
    wire_obj = bpy.data.objects.new("LightWire", wire_curve)
    bpy.context.collection.objects.link(wire_obj)
    assign(wire_obj, wire_mat)

    for index in range(26):
        x = -8.0 + index * 0.64
        z = 0.12 * math.sin(index * 0.58) - 0.34
        color = bulb_colors[index % len(bulb_colors)]
        glass = principled(
            f"BulbGlass{index}",
            color=color,
            roughness=0.04,
            transmission=0.92,
            ior=1.47,
            coat=0.5,
            coat_roughness=0.04,
        )
        glass_volume(glass, color, 2.4)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=0.13, location=(x, -0.2, z))
        bulb = bpy.context.active_object
        shade_smooth(bulb)
        assign(bulb, glass)
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.055, depth=0.07, location=(x, -0.2, z + 0.12))
        neck = bpy.context.active_object
        shade_smooth(neck)
        assign(neck, glass)
        glow = principled(
            f"BulbGlow{index}",
            color=color,
            emission=color,
            emission_strength=22.0,
            roughness=0.2,
        )
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=0.045, location=(x, -0.2, z))
        core = bpy.context.active_object
        shade_smooth(core)
        assign(core, glow)
        metal = principled(f"BulbCap{index}", color=(0.78, 0.62, 0.24), roughness=0.2, metallic=1.0)
        bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.038, depth=0.05, location=(x, -0.18, z + 0.17))
        cap = bpy.context.active_object
        assign(cap, metal)

    add_light("Key", "AREA", (0.0, -3.6, 1.5), 240, 6.0, (1.0, 0.92, 0.8), hide_glossy=True)
    add_light("Fill", "AREA", (0.0, -3.0, -0.8), 90, 5.0, (0.85, 1.0, 0.7), hide_glossy=True)
    add_light("Pine", "AREA", (0.0, -2.4, 0.8), 120, 7.0, (0.8, 1.0, 0.75), hide_glossy=True)
    add_camera((0.0, -5.8, -0.06), (0.0, 0.0, -0.06), ortho=17.4)
    render_to(os.path.join(OUT_DIR, "garland.png"))


def build_snowflake(name: str, arms: int, twist: float) -> None:
    clear_scene()
    setup_render(256, 256, transparent=True, samples=64)
    ice = principled(
        "FlakeIce",
        color=(0.92, 0.96, 1.0),
        roughness=0.06,
        transmission=0.55,
        ior=1.31,
        emission=(0.88, 0.94, 1.0),
        emission_strength=2.8,
        coat=0.4,
    )
    for index in range(arms):
        angle = twist + index * (math.tau / arms)
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
        arm = bpy.context.active_object
        arm.scale = (0.045, 0.022, 0.72)
        arm.rotation_euler = (0.0, angle, 0.0)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        assign(arm, ice)
        bevel = arm.modifiers.new("Round", "BEVEL")
        bevel.width = 0.008
        bevel.segments = 2
        for spoke, length in ((-0.38, 0.26), (-0.16, 0.2), (0.1, 0.24), (0.34, 0.18)):
            for side in (-1, 1):
                bpy.ops.mesh.primitive_cube_add(
                    size=1.0,
                    location=(math.sin(angle) * spoke, 0.0, math.cos(angle) * spoke),
                )
                branch = bpy.context.active_object
                branch.scale = (0.024, 0.016, length)
                branch.rotation_euler = (0.0, angle + side * math.radians(58), 0.0)
                bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
                assign(branch, ice)

    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.07, location=(0.0, 0.0, 0.0))
    core = bpy.context.active_object
    shade_smooth(core)
    assign(core, ice)
    add_light("Key", "AREA", (1.4, -2.2, 1.1), 140, 2.0, (0.92, 0.96, 1.0))
    add_light("Rim", "AREA", (-1.0, 1.2, 0.4), 80, 1.4, (0.8, 0.9, 1.0))
    add_camera((0.0, -3.2, 0.0), (0.0, 0.0, 0.0), ortho=1.85)
    render_to(os.path.join(OUT_DIR, f"{name}.png"))


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    only = set(argv_after_dash())
    jobs = {
        "wood": build_wood_wall,
        "ornaments": lambda: (
            build_ornament("red", (0.92, 0.12, 0.12)),
            build_ornament("blue", (0.12, 0.38, 0.98)),
            build_ornament("green", (0.1, 0.74, 0.24)),
        ),
        "icicles": build_icicles,
        "garland": build_garland,
        "snow": lambda: (
            build_snowflake("snowflake-a", 6, 0.0),
            build_snowflake("snowflake-b", 6, 0.32),
        ),
    }
    if not only:
        only = set(jobs)
    for key, job in jobs.items():
        if key in only:
            job()
    print(f"Winter assets written to {OUT_DIR}", flush=True)


if __name__ == "__main__":
    main()
