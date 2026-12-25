"""Build the pro-arena Fast Hoops models in Blender and export glTF binaries.

Upgrades hoop.glb (breakaway rim, springs, draped nylon net), backboard.glb
(beveled glass, alloy frame, shooter's square, padded stanchion) and ball.glb
(recessed channels, pebbled leather, gold foil) and court.glb (baked maple floor) while keeping every node name, origin and
size the game code relies on (see CourtWorld.tsx MovingHoop).

Game space is Y-up: X is left/right, Y is up, Z runs from the free-throw line
toward the hoop. Blender is Z-up, so each game point (x, y, z) is stored as
(x, -z, y). The glTF exporter's Y-up conversion then restores game space.

Run:  blender -b --python tools/blender/build_basketball_pro.py
"""

from __future__ import annotations

import io
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fast_hoops_textures as textures  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "client", "assets", "models")
HOOP_Y = 3.05
RIM_RADIUS = 0.23
BALL_RADIUS = 0.12


def game_point(x, y, z):
    return Vector((x, -z, y))


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.images):
        for item in list(block):
            block.remove(item)


def material(name, color, roughness, metalness=0.0, alpha=1.0, emission=None, emission_strength=1.0, coat=0.0):
    mat = bpy.data.materials.get(name)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metalness
    if coat and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.08
    if emission is not None:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        try:
            mat.surface_render_method = "BLENDED"
        except Exception:
            mat.blend_method = "BLEND"
    return mat


def select_only(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def apply_all(obj):
    select_only(obj)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def shade(obj, smooth=True):
    for polygon in obj.data.polygons:
        polygon.use_smooth = smooth


def assign(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def bevel(obj, width, segments=3, angle=math.radians(40)):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = angle
    select_only(obj)
    bpy.ops.object.modifier_apply(modifier=mod.name)


def box(name, center, size, mat, bev=0.0, segments=3):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[2], size[1])
    apply_all(obj)
    if bev > 0:
        bevel(obj, bev, segments)
    shade(obj, True)
    assign(obj, mat)
    return obj


def cylinder(name, center, radius, depth, mat, vertices=48, axis="y", bev=0.0, radius2=None):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    if radius2 is not None:
        for vert in obj.data.vertices:
            if vert.co.z > 0:
                vert.co.x *= radius2 / radius
                vert.co.y *= radius2 / radius
    if axis == "z":
        obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    elif axis == "x":
        obj.rotation_euler = (0.0, math.radians(90.0), 0.0)
    apply_all(obj)
    if bev > 0:
        bevel(obj, bev, 3)
    shade(obj, True)
    assign(obj, mat)
    return obj


def sphere(name, center, radius, mat, segments=24, rings=12, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=radius, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (scale[0], scale[2], scale[1])
    apply_all(obj)
    shade(obj, True)
    assign(obj, mat)
    return obj


def torus(name, center, major, minor, mat, major_seg=64, minor_seg=16, axis="y"):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=major_seg,
                                     minor_segments=minor_seg, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    if axis == "y":
        obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    elif axis == "x":
        obj.rotation_euler = (0.0, math.radians(90.0), 0.0)
    apply_all(obj)
    shade(obj, True)
    assign(obj, mat)
    return obj


def curve(name, points, radius, mat, cyclic=False, resolution=2, bevel_resolution=2, sides=0):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.resolution_u = resolution
    data.bevel_depth = radius
    data.bevel_resolution = bevel_resolution
    data.use_fill_caps = True
    if sides:
        # Low-poly tube with a fixed side count, for thin cords seen from a distance.
        bpy.context.collection.objects.link(bpy.data.objects.new(name, data))
        obj = bpy.data.objects[name]
        select_only(obj)
        bpy.ops.object.convert(target="MESH")
        obj = bpy.context.active_object
        obj.name = name
        apply_all(obj)
        shade(obj, True)
        assign(obj, mat)
        return obj
    spline = data.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for index, point in enumerate(points):
        loc = game_point(*point)
        spline.points[index].co = (loc.x, loc.y, loc.z, 1.0)
    spline.use_cyclic_u = cyclic
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    select_only(obj)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.active_object
    obj.name = name
    apply_all(obj)
    shade(obj, True)
    assign(obj, mat)
    return obj


def helix(name, center, radius, length, turns, wire, mat, steps_per_turn=14):
    pts = []
    steps = int(turns * steps_per_turn)
    for i in range(steps + 1):
        t = i / steps
        a = t * turns * math.tau
        along = (t - 0.5) * length
        cx, cy, cz = center
        pts.append((cx + math.cos(a) * radius, cy + math.sin(a) * radius, cz + along))
    return curve(name, pts, wire, mat, resolution=1, bevel_resolution=2)


def join(name, objects):
    objects = [o for o in objects if o is not None]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    obj = bpy.context.active_object
    obj.name = name
    obj.data.name = name
    return obj


def set_origin_game(obj, point):
    target = game_point(*point)
    shift = obj.matrix_world.inverted() @ target
    obj.data.transform(Matrix.Translation(-shift))
    obj.location = target


def braid(name, a, mid, b, mat, strand=0.0028, offset=0.0023, twists=2.0, steps=7):
    """A cord of two twisted nylon strands along the curve a -> mid -> b."""
    a, mid, b = Vector(a), Vector(mid), Vector(b)
    control = mid * 2.0 - (a + b) * 0.5
    axis = (b - a).normalized()
    side = axis.orthogonal().normalized()
    up = axis.cross(side).normalized()
    strands = []
    for phase in (0.0, math.pi):
        pts = []
        for i in range(steps):
            t = i / (steps - 1)
            p = a * (1 - t) ** 2 + control * 2 * (1 - t) * t + b * t ** 2
            ang = phase + t * twists * math.tau
            p = p + (side * math.cos(ang) + up * math.sin(ang)) * offset
            pts.append(tuple(p))
        strands.append(curve(name, pts, strand, mat, resolution=1, bevel_resolution=1))
    return join(name, strands)


# ---------------------------------------------------------------- hoop ----

def build_hoop():
    rim_paint = material("ClassicRim", (0.90, 0.26, 0.06), 0.24, 0.62, coat=0.35)
    steel = material("ClassicSteel", (0.50, 0.53, 0.57), 0.30, 0.85)
    dark_steel = material("BreakawayDark", (0.12, 0.13, 0.15), 0.38, 0.8)
    zinc = material("SpringZinc", (0.70, 0.72, 0.75), 0.22, 1.0)
    net_mat = material("ClassicNet", (0.95, 0.95, 0.92), 0.70, 0.0)
    knot_mat = net_mat  # same material keeps the net a single mesh (CourtWorld animates Net.geometry)

    parts_rim = []
    parts_rim.append(torus("Rim", (0, HOOP_Y, 0), RIM_RADIUS, 0.0175, rim_paint, 96, 20, axis="flat"))
    parts_rim.append(torus("RimLowerRing", (0, HOOP_Y - 0.034, 0), RIM_RADIUS - 0.004, 0.0075, rim_paint, 80, 10, axis="flat"))
    hooks = 12
    for i in range(hooks):
        a = (i / hooks) * math.tau + math.pi / hooks
        hx, hz = math.cos(a) * (RIM_RADIUS - 0.004), math.sin(a) * (RIM_RADIUS - 0.004)
        hook = torus("Hook%d" % i, (hx, HOOP_Y - 0.03, hz), 0.0105, 0.0032, rim_paint, 14, 6, axis="flat")
        hook.rotation_euler = (0.0, 0.0, -a)
        apply_all(hook)
        parts_rim.append(hook)
    parts_rim.append(box("RimRearPlate", (0, HOOP_Y - 0.004, RIM_RADIUS + 0.012), (0.15, 0.05, 0.03), rim_paint, bev=0.005))
    rim = join("Rim", parts_rim)
    set_origin_game(rim, (0, HOOP_Y, 0))

    parts_bracket = []
    parts_bracket.append(box("Bracket", (0, HOOP_Y + 0.004, 0.272), (0.17, 0.062, 0.17), steel, bev=0.009, segments=4))
    parts_bracket.append(box("HousingLid", (0, HOOP_Y + 0.037, 0.272), (0.176, 0.008, 0.176), dark_steel, bev=0.003))
    parts_bracket.append(box("HousingBand", (0, HOOP_Y - 0.012, 0.272), (0.174, 0.012, 0.174), rim_paint, bev=0.003))
    for side in (-1.0, 1.0):
        parts_bracket.append(helix("Spring%d" % int(side), (side * 0.05, HOOP_Y - 0.004, 0.318), 0.0165, 0.07, 6.0, 0.0038, zinc))
        parts_bracket.append(cylinder("SpringRod%d" % int(side), (side * 0.05, HOOP_Y - 0.004, 0.318), 0.005, 0.086, dark_steel, 12, axis="z"))
        parts_bracket.append(cylinder("SideBolt%d" % int(side), (side * 0.087, HOOP_Y + 0.004, 0.25), 0.009, 0.008, zinc, 6, axis="x"))
    parts_bracket.append(box("MountPlate", (0, HOOP_Y + 0.012, 0.352), (0.21, 0.12, 0.014), steel, bev=0.004))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            parts_bracket.append(cylinder("MountBolt", (sx * 0.082, HOOP_Y + 0.012 + sy * 0.04, 0.362),
                                          0.0085, 0.008, zinc, 6, axis="z"))
    bracket = join("Bracket", parts_bracket)
    set_origin_game(bracket, (0, 3.06, 0.27))

    build_net(net_mat, knot_mat)


def build_net(net_mat, knot_mat):
    loops, rows, drop = 12, 8, 0.49
    thickness = 0.0042
    knots = []
    parts = []
    for row in range(rows):
        t = row / (rows - 1)
        radius = (RIM_RADIUS - 0.012) * (1.0 - 0.30 * t * t - 0.08 * t)
        if row == rows - 1:
            radius *= 0.84
        y = HOOP_Y - 0.016 - t * drop
        twist = row * (math.pi / loops)
        row_knots = []
        for index in range(loops):
            angle = (index / loops) * math.tau + twist
            row_knots.append((math.cos(angle) * radius, y, math.sin(angle) * radius))
        knots.append(row_knots)
        if row == 0:
            for index, knot in enumerate(row_knots):
                angle = (index / loops) * math.tau
                rim_point = (math.cos(angle) * (RIM_RADIUS - 0.004), HOOP_Y - 0.03, math.sin(angle) * (RIM_RADIUS - 0.004))
                mid = ((rim_point[0] + knot[0]) / 2, (rim_point[1] + knot[1]) / 2 - 0.004, (rim_point[2] + knot[2]) / 2)
                parts.append(braid("NetLoop%d" % index, rim_point, mid, knot, net_mat))

    def sag_segment(name, a, b, sag):
        mid = ((a[0] + b[0]) / 2 * 0.985, (a[1] + b[1]) / 2 - sag, (a[2] + b[2]) / 2 * 0.985)
        return braid(name, a, mid, b, net_mat)

    for row in range(rows - 1):
        for index in range(loops):
            start = knots[row][index]
            left = knots[row + 1][index]
            right = knots[row + 1][(index + 1) % loops]
            parts.append(sag_segment("NetL%d_%d" % (row, index), start, left, 0.006))
            parts.append(sag_segment("NetR%d_%d" % (row, index), start, right, 0.006))
    for index in range(loops):
        parts.append(sag_segment("NetBottom%d" % index, knots[-1][index], knots[-1][(index + 1) % loops], 0.012))
    for row in range(rows):
        for index in range(loops):
            parts.append(sphere("Knot", knots[row][index], thickness * 1.6, knot_mat, 6, 4, scale=(1.0, 1.25, 1.0)))
    net = join("Net", parts)
    bpy.context.scene.cursor.location = (0.0, 0.0, 0.0)
    select_only(net)
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")


# ----------------------------------------------------------- backboard ----

def build_backboard():
    glass = material("Glass", (0.80, 0.90, 0.97), 0.03, 0.0, 0.22, coat=0.6)
    frame = material("GlassFrame", (0.66, 0.68, 0.71), 0.26, 0.92)
    frame_dark = material("FrameInner", (0.16, 0.17, 0.19), 0.42, 0.6)
    target = material("GlassTarget", (0.86, 0.20, 0.08), 0.38, 0.05, emission=(0.9, 0.18, 0.05), emission_strength=0.35)
    pad = material("GlassPad", (0.07, 0.09, 0.16), 0.62, 0.0)
    pad_seam = material("PadSeam", (0.03, 0.04, 0.08), 0.7, 0.0)
    steel = material("GlassPole", (0.30, 0.33, 0.38), 0.32, 0.85)
    steel_light = material("PoleTrim", (0.62, 0.64, 0.68), 0.24, 0.95)
    wrap = material("PolePad", (0.08, 0.10, 0.20), 0.66, 0.0)
    wrap_trim = material("PolePadTrim", (0.86, 0.30, 0.08), 0.5, 0.0)
    bolt = material("PoleBolt", (0.72, 0.74, 0.77), 0.25, 1.0)

    bz = 0.42
    set_origin_game(box("Board", (0, 3.40, bz), (1.80, 1.05, 0.04), glass, bev=0.006, segments=3), (0, 3.40, bz))

    top = [box("FrameTop", (0, 3.94, bz), (1.86, 0.05, 0.06), frame, bev=0.008, segments=3)]
    bottom = [box("FrameBottom", (0, 2.86, bz), (1.86, 0.05, 0.06), frame, bev=0.008, segments=3)]
    left = [box("FrameLeft", (-0.925, 3.40, bz), (0.05, 1.13, 0.06), frame, bev=0.008, segments=3)]
    right = [box("FrameRight", (0.925, 3.40, bz), (0.05, 1.13, 0.06), frame, bev=0.008, segments=3)]
    for zface in (bz - 0.0215, bz + 0.0215):
        top.append(box("GasketTop", (0, 3.912, zface), (1.80, 0.008, 0.003), frame_dark))
        bottom.append(box("GasketBottom", (0, 2.888, zface), (1.80, 0.008, 0.003), frame_dark))
        left.append(box("GasketLeft", (-0.897, 3.40, zface), (0.008, 1.03, 0.003), frame_dark))
        right.append(box("GasketRight", (0.897, 3.40, zface), (0.008, 1.03, 0.003), frame_dark))
    for sx in (-1.0, 1.0):
        side = left if sx < 0 else right
        for yy in (3.94, 2.86):
            side.append(box("CornerCap", (sx * 0.925, yy, bz - 0.031), (0.06, 0.06, 0.004), steel_light, bev=0.002))
            side.append(cylinder("CornerScrew", (sx * 0.925, yy, bz - 0.035), 0.007, 0.004, bolt, 6, axis="z"))
    set_origin_game(join("FrameTop", top), (0, 3.94, bz))
    set_origin_game(join("FrameBottom", bottom), (0, 2.86, bz))
    set_origin_game(join("FrameLeft", left), (-0.925, 3.40, bz))
    set_origin_game(join("FrameRight", right), (0.925, 3.40, bz))

    tz = 0.392
    w, h, th, d = 0.59, 0.45, 0.028, 0.008
    cy = 3.22
    parts = [
        box("Target", (0, cy + h / 2 - th / 2, tz), (w, th, d), target, bev=0.002),
        box("TargetBottom", (0, cy - h / 2 + th / 2, tz), (w, th, d), target, bev=0.002),
        box("TargetLeft", (-w / 2 + th / 2, cy, tz), (th, h - 2 * th, d), target, bev=0.002),
        box("TargetRight", (w / 2 - th / 2, cy, tz), (th, h - 2 * th, d), target, bev=0.002),
    ]
    set_origin_game(join("Target", parts), (0, cy, tz))

    pads = [box("Pad", (0, 2.78, bz), (1.80, 0.10, 0.07), pad, bev=0.022, segments=5)]
    for sx in (-0.6, -0.2, 0.2, 0.6):
        pads.append(box("PadStitch", (sx, 2.78, bz - 0.0355), (0.004, 0.09, 0.002), pad_seam))
    pads.append(box("PadSeamLine", (0, 2.738, bz - 0.0355), (1.76, 0.003, 0.002), pad_seam))
    set_origin_game(join("Pad", pads), (0, 2.78, bz))

    pz = 0.92
    poles = [cylinder("Pole", (0, 1.55, pz), 0.07, 3.10, steel, 40, radius2=0.062)]
    poles.append(cylinder("PoleCollar", (0, 0.20, pz), 0.088, 0.06, steel_light, 40, bev=0.006))
    poles.append(box("PoleBase", (0, 0.035, pz), (0.46, 0.07, 0.46), steel, bev=0.012, segments=3))
    poles.append(box("PoleBaseTop", (0, 0.078, pz), (0.34, 0.02, 0.34), steel_light, bev=0.006))
    for sx in (-1.0, 1.0):
        for sz in (-1.0, 1.0):
            poles.append(cylinder("AnchorBolt", (sx * 0.18, 0.08, pz + sz * 0.18), 0.016, 0.024, bolt, 6))
    poles.append(cylinder("PoleWrap", (0, 1.02, pz), 0.118, 1.56, wrap, 40, bev=0.02))
    poles.append(cylinder("WrapBandTop", (0, 1.72, pz), 0.122, 0.07, wrap_trim, 40, bev=0.012))
    poles.append(cylinder("WrapBandBottom", (0, 0.32, pz), 0.122, 0.07, wrap_trim, 40, bev=0.012))
    poles.append(box("WrapSeam", (0, 1.02, pz - 0.118), (0.012, 1.34, 0.004), pad_seam))
    set_origin_game(join("Pole", poles), (0, 1.55, pz))

    arms = [box("Arm", (0, 3.18, 0.68), (0.10, 0.08, 0.52), steel, bev=0.01, segments=3)]
    # Two diagonal braces rising from the pole up to the support arm.
    for sx in (-1.0, 1.0):
        pts = []
        a = (sx * 0.04, 2.38, pz - 0.03)
        b = (sx * 0.04, 3.14, 0.80)
        for k in range(2):
            t = float(k)
            pts.append(tuple(a[i] + (b[i] - a[i]) * t for i in range(3)))
        arms.append(curve("Brace", pts, 0.024, steel, resolution=1, bevel_resolution=1))
    arms.append(box("ArmPlate", (0, 3.18, 0.455), (0.30, 0.26, 0.018), steel_light, bev=0.005))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            arms.append(cylinder("ArmBolt", (sx * 0.12, 3.18 + sy * 0.10, 0.443), 0.009, 0.008, bolt, 6, axis="z"))
    arms.append(cylinder("ArmCollar", (0, 3.06, pz), 0.08, 0.10, steel_light, 32, bev=0.008))
    set_origin_game(join("Arm", arms), (0, 3.18, 0.68))

    # Green-tinted polished edge of the tempered glass pane.
    edge = material("GlassEdge", (0.35, 0.85, 0.72), 0.05, 0.1, 0.75, emission=(0.05, 0.22, 0.18), emission_strength=0.6)
    edges = [box("BoardEdge", (0, 3.40 + sy * 0.509, bz), (1.79, 0.006, 0.043), edge) for sy in (-1.0, 1.0)]
    edges += [box("BoardEdgeSide", (sx * 0.893, 3.40, bz), (0.006, 1.02, 0.043), edge) for sx in (-1.0, 1.0)]
    set_origin_game(join("BoardEdge", edges), (0, 3.40, bz))

    # Red LED strip framing the pane (the game lights it up on a make).
    led = material("BoardLed", (0.9, 0.04, 0.02), 0.35, 0.0, emission=(1.0, 0.05, 0.02), emission_strength=1.0)
    lz = bz - 0.033
    leds = [box("LedTop", (0, 3.94, lz), (1.76, 0.012, 0.006), led, bev=0.002),
            box("LedLeft", (-0.925, 3.40, lz), (0.012, 0.99, 0.006), led, bev=0.002),
            box("LedRight", (0.925, 3.40, lz), (0.012, 0.99, 0.006), led, bev=0.002),
            box("LedBottom", (0, 2.872, lz), (1.76, 0.008, 0.006), led, bev=0.002)]
    set_origin_game(join("BoardLed", leds), (0, 3.40, bz))

    # Shot-clock housing bolted on top of the frame; the digits are drawn by the game.
    shell = material("ClockShell", (0.035, 0.038, 0.048), 0.32, 0.6)
    glass_dark = material("ClockGlass", (0.008, 0.008, 0.01), 0.08, 0.2)
    clock = [box("ClockBody", (0, 4.105, bz), (0.46, 0.22, 0.10), shell, bev=0.018, segments=4),
             box("ClockScreen", (0, 4.105, bz - 0.0505), (0.40, 0.17, 0.004), glass_dark, bev=0.002),
             box("ClockLight", (0, 4.228, bz - 0.02), (0.20, 0.016, 0.03), led, bev=0.004)]
    for sx in (-0.16, 0.16):
        clock.append(cylinder("ClockPost", (sx, 3.982, bz), 0.012, 0.036, steel_light, 16))
    set_origin_game(join("ShotClock", clock), (0, 4.105, bz))

    # Portable padded stanchion base behind the baseline.
    base = [box("BaseBody", (0, 0.24, pz + 0.30), (0.95, 0.44, 0.96), pad, bev=0.09, segments=6),
            box("BaseBand", (0, 0.36, pz + 0.30), (0.965, 0.05, 0.975), wrap_trim, bev=0.012),
            box("BaseCap", (0, 0.475, pz + 0.30), (0.60, 0.05, 0.62), steel, bev=0.018)]
    for sx in (-1.0, 1.0):
        for sz in (-1.0, 1.0):
            base.append(cylinder("BaseWheel", (sx * 0.43, 0.075, pz + 0.30 + sz * 0.40), 0.075, 0.07, pad_seam, 24, axis="x", bev=0.012))
    set_origin_game(join("BaseUnit", base), (0, 0.24, pz + 0.30))


# ---------------------------------------------------------------- ball ----

def nba_seam_curves(radius):
    steps = 240
    curves = []
    equator, meridian = [], []
    for i in range(steps):
        angle = (i / steps) * math.tau
        equator.append((math.cos(angle) * radius, 0.0, math.sin(angle) * radius))
        meridian.append((math.cos(angle) * radius, math.sin(angle) * radius, 0.0))
    curves.extend((equator, meridian))
    for yaw in (0.0, math.pi * 0.5):
        curve_pts = []
        for i in range(steps):
            t = (i / steps) * math.tau
            x, y, z = math.sin(t), math.cos(t), 0.62 * math.sin(2.0 * t)
            length = math.sqrt(x * x + y * y + z * z)
            x, y, z = x / length * radius, y / length * radius, z / length * radius
            curve_pts.append((x * math.cos(yaw) + z * math.sin(yaw), y, -x * math.sin(yaw) + z * math.cos(yaw)))
        curves.append(curve_pts)
    return curves


def image_from_array(name, array, colorspace):
    height, width = array.shape[:2]
    img = bpy.data.images.new(name, width, height, alpha=False)
    img.colorspace_settings.name = colorspace
    rgba = np.concatenate([array, np.ones((height, width, 1))], axis=-1).astype(np.float32)
    img.pixels = rgba.ravel()
    return img


def build_ball():
    albedo, normal, rough = textures.ball_images(nba_seam_curves(1.0))
    albedo_img = image_from_array("ball-pro-leather", albedo, "sRGB")
    normal_img = image_from_array("ball-pro-normal", normal, "Non-Color")
    rough_img = image_from_array("ball-pro-roughness", rough, "Non-Color")

    bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=64, radius=BALL_RADIUS, location=(0, 0, 0))
    ball = bpy.context.active_object
    ball.name = "Ball"
    shade(ball, True)

    mat = bpy.data.materials.new("NbaLeather")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.42
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.18
        bsdf.inputs["Coat Roughness"].default_value = 0.3
    c = nodes.new("ShaderNodeTexImage")
    c.image = albedo_img
    links.new(c.outputs["Color"], bsdf.inputs["Base Color"])
    n = nodes.new("ShaderNodeTexImage")
    n.image = normal_img
    nm = nodes.new("ShaderNodeNormalMap")
    links.new(n.outputs["Color"], nm.inputs["Color"])
    links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    r = nodes.new("ShaderNodeTexImage")
    r.image = rough_img
    split = nodes.new("ShaderNodeSeparateColor")
    links.new(r.outputs["Color"], split.inputs["Color"])
    links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    assign(ball, mat)


def build_court():
    """A single lacquered-maple floor plane carrying baked albedo, normal and roughness maps."""
    albedo, normal, orm = textures.court_images()
    min_x, max_x, min_z, max_z = textures.COURT_BOUNDS
    corners = [(min_x, min_z), (min_x, max_z), (max_x, max_z), (max_x, min_z)]
    mesh = bpy.data.meshes.new("Court")
    mesh.from_pydata([game_point(x, 0.03, z) for x, z in corners], [], [(0, 1, 2, 3)])
    layer = mesh.uv_layers.new(name="UVMap")
    for loop, (x, z) in zip(layer.data, corners):
        loop.uv = ((x - min_x) / (max_x - min_x), 1.0 - (z - min_z) / (max_z - min_z))
    mesh.update()
    court = bpy.data.objects.new("Court", mesh)
    bpy.context.collection.objects.link(court)
    if court.data.polygons[0].normal.z < 0:
        court.data.flip_normals()

    mat = bpy.data.materials.new("Maple")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")

    def tex(name, array, space):
        node = nodes.new("ShaderNodeTexImage")
        node.image = image_from_array(name, array, space)
        return node

    links.new(tex("court-albedo", albedo, "sRGB").outputs["Color"], bsdf.inputs["Base Color"])
    nm = nodes.new("ShaderNodeNormalMap")
    links.new(tex("court-normal", normal, "Non-Color").outputs["Color"], nm.inputs["Color"])
    links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    split = nodes.new("ShaderNodeSeparateColor")
    links.new(tex("court-orm", orm, "Non-Color").outputs["Color"], split.inputs["Color"])
    links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    assign(court, mat)


def export_glb(path, texcoords=True):
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=texcoords,
        export_image_format="AUTO",
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_animations=False,
    )


def recompress_ball_textures(path):
    try:
        from PIL import Image
    except ImportError:
        print("Pillow not available inside Blender; leaving ball textures as exported")
        return
    import json
    import struct

    data = open(path, "rb").read()
    json_len = struct.unpack("<I", data[12:16])[0]
    doc = json.loads(data[20:20 + json_len])
    bin_start = 20 + json_len
    bin_len = struct.unpack("<I", data[bin_start:bin_start + 4])[0]
    blob = data[bin_start + 8:bin_start + 8 + bin_len]

    replacements = {}
    for image in doc.get("images", []):
        view = doc["bufferViews"][image["bufferView"]]
        raw = blob[view.get("byteOffset", 0):view.get("byteOffset", 0) + view["byteLength"]]
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        name = image.get("name", "")
        out = io.BytesIO()
        quality = 90 if "normal" in name else 88
        if "roughness" in name or "orm" in name:
            im = im.resize((im.width // 2, im.height // 2), Image.LANCZOS)
        im.save(out, "JPEG", quality=quality, subsampling=0, optimize=True)
        image["mimeType"] = "image/jpeg"
        replacements[image["bufferView"]] = out.getvalue()

    new_blob = bytearray()
    for vi, view in enumerate(doc["bufferViews"]):
        payload = replacements.get(vi)
        if payload is None:
            payload = blob[view.get("byteOffset", 0):view.get("byteOffset", 0) + view["byteLength"]]
        while len(new_blob) % 4:
            new_blob.append(0)
        view["byteOffset"] = len(new_blob)
        view["byteLength"] = len(payload)
        new_blob.extend(payload)
    while len(new_blob) % 4:
        new_blob.append(0)
    doc["buffers"][0]["byteLength"] = len(new_blob)
    js = json.dumps(doc, separators=(",", ":")).encode()
    while len(js) % 4:
        js += b" "
    out = bytearray()
    total = 12 + 8 + len(js) + 8 + len(new_blob)
    out += struct.pack("<III", 0x46546C67, 2, total)
    out += struct.pack("<II", len(js), 0x4E4F534A) + js
    out += struct.pack("<II", len(new_blob), 0x004E4942) + new_blob
    open(path, "wb").write(out)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    clear_scene()
    build_hoop()
    export_glb(os.path.join(OUT_DIR, "hoop.glb"), texcoords=False)
    clear_scene()
    build_backboard()
    export_glb(os.path.join(OUT_DIR, "backboard.glb"), texcoords=False)
    clear_scene()
    build_ball()
    ball_path = os.path.join(OUT_DIR, "ball.glb")
    export_glb(ball_path)
    recompress_ball_textures(ball_path)
    clear_scene()
    build_court()
    court_path = os.path.join(OUT_DIR, "court.glb")
    export_glb(court_path)
    recompress_ball_textures(court_path)
    for name in ("hoop.glb", "backboard.glb", "ball.glb", "court.glb"):
        print("exported", name, os.path.getsize(os.path.join(OUT_DIR, name)))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Blender model build failed: %s" % error, file=sys.stderr)
        raise
