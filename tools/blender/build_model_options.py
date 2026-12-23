"""Build three visual options each for the ball, hoop, backboard, and court."""

from __future__ import annotations

import math
import os
import sys

import bpy
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "client", "assets", "models", "options")
PREVIEW_DIR = os.path.join(ROOT, "tools", "blender", "previews")
HOOP_Y = 3.05
RIM_RADIUS = 0.23
BALL_RADIUS = 0.12


def game_point(x: float, y: float, z: float) -> Vector:
    return Vector((x, -z, y))


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.cameras, bpy.data.lights):
        for item in list(block):
            block.remove(item)


def material(name: str, color: tuple[float, float, float], roughness: float, metalness: float = 0.0, alpha: float = 1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metalness
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    return mat


def assign(obj, mat) -> None:
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def select_only(obj) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def apply_transforms(obj, rotation: bool = False) -> None:
    select_only(obj)
    bpy.ops.object.transform_apply(location=False, rotation=rotation, scale=True)


def shade_smooth(obj) -> None:
    mesh = obj.data
    if hasattr(mesh, "shade_smooth"):
        mesh.shade_smooth()
        return
    for polygon in mesh.polygons:
        polygon.use_smooth = True


def add_box(name: str, center, size, mat):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[2], size[1])
    apply_transforms(obj)
    assign(obj, mat)
    return obj


def add_cylinder(name: str, center, radius: float, depth: float, mat, vertices: int = 32):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    shade_smooth(obj)
    assign(obj, mat)
    return obj


def add_uv_sphere(name: str, center, radius: float, mat, segments: int = 48, rings: int = 24):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments, ring_count=rings, radius=radius, location=game_point(*center)
    )
    obj = bpy.context.active_object
    obj.name = name
    shade_smooth(obj)
    assign(obj, mat)
    return obj


def add_torus(name: str, center, major: float, minor: float, mat, major_seg: int = 48, minor_seg: int = 14, axis: str = "flat"):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major,
        minor_radius=minor,
        major_segments=major_seg,
        minor_segments=minor_seg,
        location=game_point(*center),
    )
    obj = bpy.context.active_object
    obj.name = name
    if axis == "y":
        obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    elif axis == "x":
        obj.rotation_euler = (0.0, math.radians(90.0), 0.0)
    apply_transforms(obj, rotation=True)
    shade_smooth(obj)
    assign(obj, mat)
    return obj


def add_curve(name: str, points, radius: float, mat, cyclic: bool = False):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 8
    curve.bevel_depth = radius
    curve.bevel_resolution = 3
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for index, point in enumerate(points):
        loc = game_point(*point)
        spline.points[index].co = (loc.x, loc.y, loc.z, 1.0)
    spline.use_cyclic_u = cyclic
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    assign(obj, mat)
    select_only(obj)
    bpy.ops.object.convert(target="MESH")
    mesh_obj = bpy.context.active_object
    mesh_obj.name = name
    shade_smooth(mesh_obj)
    assign(mesh_obj, mat)
    return mesh_obj


def nba_seam_curves(radius: float):
    """Classic 8-panel game-ball seams: two ribs, one equator, and two bowed panel curves."""
    steps = 160
    curves = []
    equator = []
    meridian = []
    for i in range(steps):
        angle = (i / steps) * math.tau
        equator.append((math.cos(angle) * radius, 0.0, math.sin(angle) * radius))
        meridian.append((math.cos(angle) * radius, math.sin(angle) * radius, 0.0))
    curves.extend((equator, meridian))
    for yaw in (0.0, math.pi * 0.5):
        curve = []
        for i in range(steps):
            t = (i / steps) * math.tau
            x = math.sin(t)
            y = math.cos(t)
            z = 0.62 * math.sin(2.0 * t)
            length = math.sqrt(x * x + y * y + z * z)
            x, y, z = x / length * radius, y / length * radius, z / length * radius
            curve.append(
                (
                    x * math.cos(yaw) + z * math.sin(yaw),
                    y,
                    -x * math.sin(yaw) + z * math.cos(yaw),
                )
            )
        curves.append(curve)
    return curves


def _hash_noise(ix: int, iy: int) -> float:
    value = (ix * 374761393 + iy * 668265263) & 0xFFFFFFFF
    value = (value ^ (value >> 13)) * 1274126177 & 0xFFFFFFFF
    return ((value ^ (value >> 16)) & 0xFFFFFFFF) / 4294967295.0


def _pebble(u: float, v: float) -> float:
    x = u * 220.0
    y = v * 110.0
    x0 = math.floor(x)
    y0 = math.floor(y)
    tx = x - x0
    ty = y - y0
    tx = tx * tx * (3.0 - 2.0 * tx)
    ty = ty * ty * (3.0 - 2.0 * ty)
    n00 = _hash_noise(int(x0), int(y0))
    n10 = _hash_noise(int(x0) + 1, int(y0))
    n01 = _hash_noise(int(x0), int(y0) + 1)
    n11 = _hash_noise(int(x0) + 1, int(y0) + 1)
    return (n00 * (1.0 - tx) + n10 * tx) * (1.0 - ty) + (n01 * (1.0 - tx) + n11 * tx) * ty


def _uv_from_game_point(point, radius: float):
    local = game_point(*point)
    lon = math.atan2(local.y, local.x)
    lat = math.asin(max(-1.0, min(1.0, local.z / radius)))
    return lon / math.tau + 0.5, 0.5 + lat / math.pi


def _paint_seam(mask, width: int, height: int, curve, radius: float, thickness: float) -> None:
    for point in curve:
        u, v = _uv_from_game_point(point, radius)
        cx = u * width
        cy = v * height
        reach = int(thickness) + 2
        for dy in range(-reach, reach + 1):
            py = int(cy) + dy
            if py < 0 or py >= height:
                continue
            for dx in range(-reach, reach + 1):
                px = int(cx) + dx
                wrapped = px % width
                dist = math.hypot(dx + (cx - int(cx)), dy + (cy - int(cy)))
                if dist <= thickness:
                    mask[py * width + wrapped] = max(mask[py * width + wrapped], 1.0 - dist / (thickness + 0.35))


def make_nba_ball_images(radius: float):
    width = 1024
    height = 512
    seam_mask = [0.0] * (width * height)
    for curve in nba_seam_curves(radius):
        samples = []
        for index, point in enumerate(curve):
            nxt = curve[(index + 1) % len(curve)]
            for step in range(6):
                t = step / 6
                samples.append(
                    (
                        point[0] + (nxt[0] - point[0]) * t,
                        point[1] + (nxt[1] - point[1]) * t,
                        point[2] + (nxt[2] - point[2]) * t,
                    )
                )
        _paint_seam(seam_mask, width, height, samples, radius, 3.4)

    albedo = bpy.data.images.new("NbaBallLeather", width, height, alpha=True)
    normal = bpy.data.images.new("NbaBallNormal", width, height, alpha=True)
    albedo_pixels = [0.0] * (width * height * 4)
    normal_pixels = [0.0] * (width * height * 4)
    heights = [0.0] * (width * height)

    for y in range(height):
        v = (y + 0.5) / height
        for x in range(width):
            u = (x + 0.5) / width
            pebble = _pebble(u, v)
            fine = _pebble(u * 2.7 + 0.13, v * 2.7 + 0.07)
            grain = pebble * 0.72 + fine * 0.28
            seam = seam_mask[y * width + x]
            index = (y * width + x) * 4
            orange = (
                0.78 + grain * 0.10,
                0.32 + grain * 0.07,
                0.09 + grain * 0.03,
            )
            channel = (
                0.05 + grain * 0.02,
                0.035 + grain * 0.015,
                0.03 + grain * 0.01,
            )
            mix = min(1.0, seam * 1.15)
            albedo_pixels[index] = orange[0] * (1.0 - mix) + channel[0] * mix
            albedo_pixels[index + 1] = orange[1] * (1.0 - mix) + channel[1] * mix
            albedo_pixels[index + 2] = orange[2] * (1.0 - mix) + channel[2] * mix
            albedo_pixels[index + 3] = 1.0
            heights[y * width + x] = grain * 0.55 - mix * 0.85

    for y in range(height):
        for x in range(width):
            left = heights[y * width + ((x - 1) % width)]
            right = heights[y * width + ((x + 1) % width)]
            down = heights[max(0, y - 1) * width + x]
            up = heights[min(height - 1, y + 1) * width + x]
            dx = (left - right) * 2.4
            dy = (down - up) * 2.4
            dz = 1.0
            length = math.sqrt(dx * dx + dy * dy + dz * dz)
            index = (y * width + x) * 4
            normal_pixels[index] = dx / length * 0.5 + 0.5
            normal_pixels[index + 1] = dy / length * 0.5 + 0.5
            normal_pixels[index + 2] = dz / length * 0.5 + 0.5
            normal_pixels[index + 3] = 1.0

    albedo.colorspace_settings.name = "sRGB"
    normal.colorspace_settings.name = "Non-Color"
    albedo.pixels = albedo_pixels
    normal.pixels = normal_pixels
    texture_dir = os.path.join(OUT_DIR)
    os.makedirs(texture_dir, exist_ok=True)
    albedo.filepath_raw = os.path.join(texture_dir, "ball-classic-leather.png")
    normal.filepath_raw = os.path.join(texture_dir, "ball-classic-normal.png")
    albedo.file_format = "PNG"
    normal.file_format = "PNG"
    albedo.save()
    normal.save()
    return albedo, normal


def nba_leather_material(albedo, normal):
    mat = bpy.data.materials.new("NbaLeather")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.48
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.35

    color_node = nodes.new("ShaderNodeTexImage")
    color_node.image = albedo
    color_node.location = (-420, 180)
    links.new(color_node.outputs["Color"], bsdf.inputs["Base Color"])

    normal_tex = nodes.new("ShaderNodeTexImage")
    normal_tex.image = normal
    normal_tex.location = (-420, -80)
    normal_map = nodes.new("ShaderNodeNormalMap")
    normal_map.location = (-160, -80)
    links.new(normal_tex.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def basketball_seams(radius: float, wobble: float = 0.0):
    seams = []
    steps = 72
    equator = []
    meridian = []
    for i in range(steps):
        angle = (i / steps) * math.tau
        equator.append((math.cos(angle) * radius, math.sin(angle) * radius, 0.0))
        meridian.append((math.cos(angle) * radius, 0.0, math.sin(angle) * radius))
    seams.extend((equator, meridian))
    for sign in (-1.0, 1.0):
        seam = []
        for i in range(steps):
            t = (i / steps) * math.tau
            seam.append(
                (
                    math.sin(t) * radius * (0.92 + wobble),
                    sign * math.cos(t) * radius * 0.55,
                    math.cos(t * 2.0) * radius * 0.42,
                )
            )
        seams.append(seam)
    return seams


def add_seams(radius: float, mat, thickness: float, wobble: float = 0.0) -> None:
    for index, seam in enumerate(basketball_seams(radius, wobble)):
        add_curve(f"Seam{index}", seam, thickness, mat, cyclic=True)


def build_ball_classic() -> None:
    albedo, normal = make_nba_ball_images(BALL_RADIUS)
    leather = nba_leather_material(albedo, normal)
    add_uv_sphere("Ball", (0, 0, 0), BALL_RADIUS, leather, 96, 64)


def build_ball_street() -> None:
    rubber = material("StreetRubber", (0.28, 0.12, 0.07), 0.88, 0.0)
    seam = material("StreetSeam", (0.08, 0.06, 0.05), 0.8)
    add_uv_sphere("Ball", (0, 0, 0), BALL_RADIUS, rubber, 32, 16)
    add_seams(BALL_RADIUS * 1.025, seam, 0.011, 0.04)


def build_ball_two_tone() -> None:
    cream = material("ToneCream", (0.93, 0.86, 0.70), 0.42, 0.02)
    orange = material("ToneOrange", (0.90, 0.40, 0.12), 0.4, 0.03)
    seam = material("ToneSeam", (0.10, 0.07, 0.05), 0.5)
    ball = add_uv_sphere("Ball", (0, 0, 0), BALL_RADIUS, orange, 64, 32)
    ball.data.materials.append(cream)
    for polygon in ball.data.polygons:
        if abs(polygon.center.z) < BALL_RADIUS * 0.34:
            polygon.material_index = 1
    add_seams(BALL_RADIUS * 1.015, seam, 0.0055)


def add_diamond_net(net_color, loops: int = 12, rows: int = 8, drop: float = 0.48, thickness: float = 0.0045) -> None:
    knots = []
    for row in range(rows):
        t = row / (rows - 1)
        radius = (RIM_RADIUS - 0.012) * (1.0 - 0.38 * t)
        if row == rows - 1:
            radius *= 0.78
        y = HOOP_Y - 0.015 - t * drop
        twist = row * (math.pi / loops)
        row_knots = []
        for index in range(loops):
            angle = (index / loops) * math.tau + twist
            row_knots.append((math.cos(angle) * radius, y, math.sin(angle) * radius))
        knots.append(row_knots)
        if row == 0:
            for index, knot in enumerate(row_knots):
                angle = (index / loops) * math.tau
                rim_point = (math.cos(angle) * (RIM_RADIUS - 0.004), HOOP_Y - 0.012, math.sin(angle) * (RIM_RADIUS - 0.004))
                add_curve(f"NetLoop{index}", [rim_point, knot], thickness, net_color, cyclic=False)
    for row in range(rows - 1):
        for index in range(loops):
            start = knots[row][index]
            left = knots[row + 1][index]
            right = knots[row + 1][(index + 1) % loops]
            add_curve(f"NetL{row}_{index}", [start, left], thickness, net_color, cyclic=False)
            add_curve(f"NetR{row}_{index}", [start, right], thickness, net_color, cyclic=False)
    for index in range(loops):
        add_curve(
            f"NetBottom{index}",
            [knots[-1][index], knots[-1][(index + 1) % loops]],
            thickness * 0.9,
            net_color,
            cyclic=False,
        )


def add_string_net(rim_color, net_color, strands: int, drop: float, thickness: float) -> None:
    net_bottom = HOOP_Y - drop
    for strand in range(strands):
        angle = (strand / strands) * math.tau
        points = []
        for step in range(9):
            t = step / 8
            radius = RIM_RADIUS - 0.02 - t * 0.09
            y = HOOP_Y - 0.01 - t * (HOOP_Y - 0.01 - net_bottom)
            twist = angle + t * 0.35
            points.append((math.cos(twist) * radius, y, math.sin(twist) * radius))
        add_curve(f"Strand{strand}", points, thickness, net_color, cyclic=False)
    for ring, t in enumerate((0.3, 0.58, 0.84)):
        radius = RIM_RADIUS - 0.02 - t * 0.09
        y = HOOP_Y - 0.01 - t * (HOOP_Y - 0.01 - net_bottom)
        points = [
            (math.cos((i / strands) * math.tau + t * 0.35) * radius, y, math.sin((i / strands) * math.tau + t * 0.35) * radius)
            for i in range(strands)
        ]
        add_curve(f"NetRing{ring}", points, thickness * 0.75, net_color, cyclic=True)


def build_hoop_classic() -> None:
    rim = material("ClassicRim", (0.90, 0.28, 0.08), 0.26, 0.55)
    steel = material("ClassicSteel", (0.55, 0.58, 0.62), 0.32, 0.7)
    net = material("ClassicNet", (0.96, 0.96, 0.94), 0.62, 0.0)
    add_torus("Rim", (0, HOOP_Y, 0), RIM_RADIUS, 0.018, rim, 64, 18)
    add_box("Bracket", (0, HOOP_Y + 0.01, 0.27), (0.16, 0.05, 0.18), steel)
    add_diamond_net(net)


def build_hoop_double() -> None:
    rim = material("DoubleRim", (0.78, 0.12, 0.10), 0.24, 0.7)
    steel = material("DoubleSteel", (0.35, 0.36, 0.38), 0.28, 0.75)
    net = material("DoubleNet", (0.85, 0.18, 0.14), 0.6)
    add_torus("RimOuter", (0, HOOP_Y, 0), RIM_RADIUS + 0.018, 0.014, rim, 64, 16)
    add_torus("RimInner", (0, HOOP_Y - 0.012, 0), RIM_RADIUS - 0.01, 0.012, steel, 56, 14)
    add_box("Breakaway", (0, HOOP_Y + 0.03, 0.28), (0.20, 0.08, 0.16), steel)
    add_cylinder("Spring", (0, HOOP_Y - 0.02, 0.30), 0.025, 0.08, steel, 16)
    add_string_net(rim, net, 12, 0.38, 0.007)


def build_hoop_chain() -> None:
    rim = material("ChainRim", (0.55, 0.56, 0.58), 0.35, 0.8)
    link = material("ChainLink", (0.72, 0.73, 0.75), 0.3, 0.85)
    add_torus("Rim", (0, HOOP_Y, 0), RIM_RADIUS, 0.022, rim, 48, 14)
    add_box("Bracket", (0, HOOP_Y + 0.02, 0.26), (0.18, 0.06, 0.16), rim)
    for strand in range(12):
        angle = (strand / 12) * math.tau
        for step in range(6):
            t = step / 5
            radius = RIM_RADIUS - 0.015 - t * 0.08
            y = HOOP_Y - 0.03 - t * 0.40
            twist = angle + (0.18 if step % 2 else 0.0)
            add_torus(
                f"Link{strand}_{step}",
                (math.cos(twist) * radius, y, math.sin(twist) * radius),
                0.018,
                0.0045,
                link,
                12,
                8,
                "flat" if step % 2 == 0 else "x",
            )


def build_backboard_glass() -> None:
    glass = material("Glass", (0.78, 0.88, 0.96), 0.04, 0.02, 0.22)
    frame = material("GlassFrame", (0.72, 0.73, 0.75), 0.34, 0.55)
    target = material("GlassTarget", (0.82, 0.18, 0.10), 0.4)
    pad = material("GlassPad", (0.12, 0.13, 0.16), 0.7)
    steel = material("GlassPole", (0.45, 0.49, 0.54), 0.3, 0.72)
    add_box("Board", (0, 3.40, 0.42), (1.80, 1.05, 0.04), glass)
    add_box("FrameTop", (0, 3.94, 0.42), (1.86, 0.05, 0.06), frame)
    add_box("FrameBottom", (0, 2.86, 0.42), (1.86, 0.05, 0.06), frame)
    add_box("FrameLeft", (-0.925, 3.40, 0.42), (0.05, 1.13, 0.06), frame)
    add_box("FrameRight", (0.925, 3.40, 0.42), (0.05, 1.13, 0.06), frame)
    add_box("Target", (0, 3.22, 0.392), (0.59, 0.45, 0.012), target)
    add_box("Pad", (0, 2.78, 0.42), (1.80, 0.10, 0.07), pad)
    add_cylinder("Pole", (0, 1.55, 0.92), 0.07, 3.10, steel, 24)
    add_box("Arm", (0, 3.18, 0.68), (0.10, 0.08, 0.52), steel)


def build_backboard_fan() -> None:
    board = material("FanBoard", (0.96, 0.96, 0.94), 0.28, 0.04)
    frame = material("FanFrame", (0.20, 0.22, 0.28), 0.4, 0.4)
    target = material("FanTarget", (0.15, 0.35, 0.72), 0.4)
    steel = material("FanPole", (0.38, 0.40, 0.44), 0.32, 0.7)
    fan = add_cylinder("Fan", (0, 3.38, 0.42), 0.92, 0.045, board, 48)
    fan.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    apply_transforms(fan, rotation=True)
    add_torus("FanRim", (0, 3.38, 0.42), 0.92, 0.028, frame, 48, 10, "y")
    add_box("FanTarget", (0, 3.18, 0.392), (0.50, 0.38, 0.012), target)
    add_cylinder("Pole", (0, 1.55, 0.95), 0.065, 3.10, steel, 20)
    add_box("Arm", (0, 3.05, 0.70), (0.08, 0.08, 0.50), steel)


def build_backboard_school() -> None:
    board = material("SchoolBoard", (0.95, 0.95, 0.93), 0.45, 0.02)
    frame = material("SchoolFrame", (0.08, 0.08, 0.09), 0.5, 0.2)
    target = material("SchoolTarget", (0.75, 0.12, 0.10), 0.42)
    pad = material("SchoolPad", (0.18, 0.08, 0.08), 0.75)
    steel = material("SchoolPole", (0.25, 0.27, 0.30), 0.4, 0.55)
    add_box("Board", (0, 3.40, 0.42), (1.80, 1.05, 0.07), board)
    add_box("FrameTop", (0, 3.955, 0.40), (1.92, 0.06, 0.05), frame)
    add_box("FrameBottom", (0, 2.845, 0.40), (1.92, 0.06, 0.05), frame)
    add_box("FrameLeft", (-0.93, 3.40, 0.40), (0.06, 1.17, 0.05), frame)
    add_box("FrameRight", (0.93, 3.40, 0.40), (0.06, 1.17, 0.05), frame)
    add_box("TargetTop", (0, 3.445, 0.378), (0.59, 0.035, 0.012), target)
    add_box("TargetBottom", (0, 3.005, 0.378), (0.59, 0.035, 0.012), target)
    add_box("TargetLeft", (-0.295, 3.225, 0.378), (0.035, 0.44, 0.012), target)
    add_box("TargetRight", (0.295, 3.225, 0.378), (0.035, 0.44, 0.012), target)
    add_box("Pad", (0, 2.76, 0.42), (1.84, 0.14, 0.10), pad)
    add_cylinder("Pole", (0, 1.55, 0.95), 0.08, 3.10, steel, 16)
    add_box("Base", (0, 0.08, 0.95), (0.50, 0.16, 0.50), steel)


def add_arc_line(name: str, radius: float, y: float, z_center: float, width: float, mat) -> None:
    steps = 48
    mesh = bpy.data.meshes.new(name)
    verts = []
    faces = []
    half = width * 0.5
    for i in range(steps + 1):
        t = math.pi + math.pi * (i / steps)
        verts.append(game_point(math.cos(t) * (radius + half), y, z_center + math.sin(t) * (radius + half)))
        verts.append(game_point(math.cos(t) * (radius - half), y, z_center + math.sin(t) * (radius - half)))
    for i in range(steps):
        a = i * 2
        faces.append((a, a + 1, a + 3, a + 2))
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    assign(obj, mat)


def build_court_maple() -> None:
    wood_a = material("MapleA", (0.78, 0.52, 0.28), 0.55, 0.03)
    wood_b = material("MapleB", (0.70, 0.44, 0.22), 0.58, 0.03)
    paint = material("MapleLane", (0.62, 0.30, 0.14), 0.55)
    line = material("MapleLine", (0.95, 0.90, 0.80), 0.45)
    add_box("Floor", (0, -0.06, 7.4), (14.4, 0.08, 18.2), wood_a)
    for index in range(18):
        x = -7.2 + (14.4 / 18) * (index + 0.5)
        add_box(f"Plank{index}", (x, 0.012, 7.4), (14.4 / 18 - 0.02, 0.024, 18.2), wood_a if index % 2 == 0 else wood_b)
    add_box("Lane", (0, 0.032, 10.4), (4.9, 0.01, 6.0), paint)
    add_box("FT", (0, 0.042, 0.10), (3.6, 0.008, 0.08), line)
    add_box("Left", (-2.45, 0.042, 10.4), (0.08, 0.008, 6.0), line)
    add_box("Right", (2.45, 0.042, 10.4), (0.08, 0.008, 6.0), line)
    add_arc_line("Arc", 6.05, 0.042, 0.10, 0.08, line)
    add_torus("Circle", (0, 0.042, 0.10), 1.80, 0.035, line, 48, 10)


def build_court_outdoor() -> None:
    asphalt = material("Asphalt", (0.28, 0.29, 0.30), 0.85)
    paint = material("OutdoorKey", (0.18, 0.32, 0.22), 0.7)
    line = material("OutdoorLine", (0.92, 0.82, 0.18), 0.55)
    add_box("Floor", (0, -0.04, 7.4), (14.4, 0.10, 18.2), asphalt)
    add_box("Lane", (0, 0.02, 10.4), (4.9, 0.012, 6.0), paint)
    add_box("FT", (0, 0.03, 0.10), (3.6, 0.008, 0.08), line)
    add_box("Left", (-2.45, 0.03, 10.4), (0.08, 0.008, 6.0), line)
    add_box("Right", (2.45, 0.03, 10.4), (0.08, 0.008, 6.0), line)
    add_arc_line("Arc", 6.05, 0.03, 0.10, 0.08, line)
    add_torus("Circle", (0, 0.03, 0.10), 1.80, 0.035, line, 40, 8)


def build_court_gym() -> None:
    floor = material("GymFloor", (0.42, 0.28, 0.16), 0.5, 0.04)
    paint = material("GymKey", (0.08, 0.28, 0.42), 0.48)
    line = material("GymLine", (0.95, 0.95, 0.92), 0.4)
    apron = material("GymApron", (0.12, 0.14, 0.18), 0.7)
    add_box("Apron", (0, -0.08, 7.4), (16.0, 0.08, 19.4), apron)
    add_box("Floor", (0, -0.02, 7.4), (14.4, 0.08, 18.2), floor)
    add_box("Lane", (0, 0.028, 10.4), (4.9, 0.012, 6.0), paint)
    add_box("FT", (0, 0.036, 0.10), (3.6, 0.008, 0.08), line)
    add_box("Left", (-2.45, 0.036, 10.4), (0.08, 0.008, 6.0), line)
    add_box("Right", (2.45, 0.036, 10.4), (0.08, 0.008, 6.0), line)
    add_box("Base", (0, 0.036, 13.4), (4.98, 0.008, 0.08), line)
    add_arc_line("Arc", 6.05, 0.036, 0.10, 0.08, line)
    add_torus("Circle", (0, 0.036, 0.10), 1.80, 0.035, line, 48, 10)


def setup_preview(kind: str) -> None:
    world = bpy.data.worlds.new("PreviewWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.08, 0.10, 0.14, 1.0)
    bg.inputs[1].default_value = 0.6

    light_data = bpy.data.lights.new("Key", "AREA")
    fill_data = bpy.data.lights.new("Fill", "AREA")
    if kind == "court":
        light_data.energy = 1800
        light_data.size = 10
        light_loc = (6.0, -4.0, 12.0)
        fill_data.energy = 700
        fill_data.size = 12
        fill_loc = (-6.0, 2.0, 8.0)
    elif kind == "backboard":
        light_data.energy = 700
        light_data.size = 4
        light_loc = (2.8, 2.8, 4.8)
        fill_data.energy = 320
        fill_data.size = 5
        fill_loc = (-2.2, 2.2, 3.4)
    else:
        light_data.energy = 400
        light_data.size = 3
        light_loc = (2.4, -3.2, 3.4)
        fill_data.energy = 120
        fill_data.size = 4
        fill_loc = (-2.6, -1.4, 2.2)
    light = bpy.data.objects.new("Key", light_data)
    bpy.context.collection.objects.link(light)
    light.location = light_loc
    fill = bpy.data.objects.new("Fill", fill_data)
    bpy.context.collection.objects.link(fill)
    fill.location = fill_loc

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    if kind == "ball":
        cam.location = (0.42, -0.50, 0.22)
        look = Vector((0, 0, 0))
        cam_data.lens = 50
    elif kind == "hoop":
        cam.location = (0.62, 0.78, 3.42)
        look = Vector((0.0, 0.05, 2.88))
        cam_data.lens = 45
    elif kind == "backboard":
        cam.location = (2.5, 3.9, 3.05)
        look = Vector((0.0, -0.50, 2.40))
        cam_data.lens = 32
    else:
        cam.location = (12.4, 14.8, 13.2)
        look = Vector((0.0, -7.2, 0.0))
        cam_data.lens = 28
    direction = look - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 720
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"


def export_glb(path: str) -> None:
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_image_format="AUTO",
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_animations=False,
    )


OPTIONS = {
    "ball": [
        ("classic", build_ball_classic),
        ("street", build_ball_street),
        ("two-tone", build_ball_two_tone),
    ],
    "hoop": [
        ("classic", build_hoop_classic),
        ("double-rim", build_hoop_double),
        ("chain", build_hoop_chain),
    ],
    "backboard": [
        ("glass", build_backboard_glass),
        ("fan", build_backboard_fan),
        ("school", build_backboard_school),
    ],
    "court": [
        ("maple", build_court_maple),
        ("outdoor", build_court_outdoor),
        ("gym", build_court_gym),
    ],
}


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    for kind, variants in OPTIONS.items():
        for name, builder in variants:
            clear_scene()
            builder()
            glb = os.path.join(OUT_DIR, f"{kind}-{name}.glb")
            export_glb(glb)
            setup_preview(kind)
            preview = os.path.join(PREVIEW_DIR, f"{kind}-{name}.png")
            bpy.context.scene.render.filepath = preview
            bpy.ops.render.render(write_still=True)
            print(f"wrote {glb} and {preview}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"option build failed: {error}", file=sys.stderr)
        raise
