"""Galaxy Blitz art: ships, mothership, asteroids and the deep space backdrop.

Run: blender -b -P tools/blender/build_galaxy.py -- [models] [backdrop] [sheet=out.png]
Ships are authored with Z up. The player's nose points +Y (away from the camera in game),
enemy noses point -Y (towards the player).
"""
import math
import os
import random
import sys

import numpy as np

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import galaxy_textures as tx  # noqa: E402
from galaxy_backdrop import paint_backdrop  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets"))
TAU = math.tau


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(11)


def mat(name, color, rough=0.45, metal=0.0, emit=None, power=1.0, coat=0.0):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    return m


def obj(name, bm, material, smooth=True, angle=38):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    if smooth:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(angle))
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


def loft(name, sections, material, segs=32, power=1.0, cx=0.0, cz=0.0):
    """Skin superellipse cross sections (y, half width, half height, z offset) along Y."""
    bm = bmesh.new()
    rings = []
    for y, w, h, z in sections:
        ring = []
        for i in range(segs):
            a = TAU * i / segs
            c, s = math.cos(a), math.sin(a)
            ring.append(bm.verts.new((cx + math.copysign(abs(c) ** power, c) * w, y, cz + z + math.copysign(abs(s) ** power, s) * h)))
        rings.append(ring)
    for p, q in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((p[i], p[j], q[j], q[i]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    return obj(name, bm, material)


def plate(name, outline, z, thickness, material, bevel=0.012, droop=0.0, mirror=True):
    """Extrude a top view outline [(x, y)] into a bevelled slab, mirrored across X."""
    made = []
    for side in ((1, -1) if mirror else (1,)):
        bm = bmesh.new()
        top = [bm.verts.new((x * side, y, z + thickness / 2 - droop * abs(x))) for x, y in outline]
        bottom = [bm.verts.new((x * side, y, z - thickness / 2 - droop * abs(x))) for x, y in outline]
        bm.faces.new(top)
        bm.faces.new(bottom[::-1])
        n = len(outline)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((top[i], bottom[i], bottom[j], top[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if bevel:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
        made.append(obj(name, bm, material, angle=30))
    return made


def ball(name, center, scale, material, subdiv=3):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    bmesh.ops.scale(bm, vec=scale, verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return obj(name, bm, material, angle=60)


def torus(name, center, radius, thick, material, axis="Y", segs=40, sides=10):
    bm = bmesh.new()
    rings = []
    for i in range(segs):
        a = TAU * i / segs
        ring = []
        for k in range(sides):
            b = TAU * k / sides
            r = radius + math.cos(b) * thick
            p = Vector((math.cos(a) * r, math.sin(b) * thick, math.sin(a) * r)) if axis == "Y" else Vector((math.cos(a) * r, math.sin(a) * r, math.sin(b) * thick))
            ring.append(bm.verts.new(p + Vector(center)))
        rings.append(ring)
    for i in range(segs):
        p, q = rings[i], rings[(i + 1) % segs]
        for k in range(sides):
            j = (k + 1) % sides
            bm.faces.new((p[k], p[j], q[j], q[k]))
    return obj(name, bm, material, angle=60)


def export(filename):
    path = os.path.join(ROOT, "models", filename)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True,
                              export_image_format="JPEG", export_image_quality=86)
    print("EXPORTED", filename, os.path.getsize(path) // 1024, "KB")



# ---------------------------------------------------------------- upgrade detail
# Extra sculpted, bevelled greebles layered onto the ships: raised armor plates with dark
# panel gaps, canopy frames, vents and engine hardware. Silhouettes and sizes stay the same
# so the existing hitboxes still line up with what the player sees.
def box(name, center, size, material, bevel=0.006, rot=(0, 0, 0), segments=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=list(bm.edges) + list(bm.verts), offset=bevel, segments=segments, affect="EDGES", clamp_overlap=True)
    o = obj(name, bm, material, angle=35)
    o.rotation_euler = rot
    o.location = center
    return o


def cyl(name, center, radius, depth, material, axis="Y", segs=20, r2=None, bevel=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=radius, radius2=radius if r2 is None else r2, depth=depth)
    if axis == "Y":
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, "X"), verts=bm.verts)
    elif axis == "X":
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, "Y"), verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return obj(name, bm, material, angle=40)


def ring(name, center, radii, thick, material, segs=40, sides=8):
    """Flat elliptical ring lying in the XY plane (a canopy frame)."""
    bm = bmesh.new()
    rx, ry = radii
    rings = []
    for i in range(segs):
        a = TAU * i / segs
        n = Vector((math.cos(a) / rx, math.sin(a) / ry, 0)).normalized()
        base = Vector((math.cos(a) * rx, math.sin(a) * ry, 0))
        loop = []
        for k in range(sides):
            b = TAU * k / sides
            loop.append(bm.verts.new(base + n * math.cos(b) * thick + Vector((0, 0, math.sin(b) * thick * 0.8)) + Vector(center)))
        rings.append(loop)
    for i in range(segs):
        p, q = rings[i], rings[(i + 1) % segs]
        for k in range(sides):
            j = (k + 1) % sides
            bm.faces.new((p[k], p[j], q[j], q[k]))
    return obj(name, bm, material, angle=60)


def strip(name, a, b, width, z, material, side=1, height=0.008):
    """A thin raised strip from top-view point a to point b, mirrored by side."""
    (x0, y0), (x1, y1) = a, b
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    mx, my = (x0 + x1) / 2, (y0 + y1) / 2
    return box(name, (side * mx, my, z), (width, length, height), material, min(width, height) * 0.3, rot=(0, 0, math.atan2(-side * dx, dy)))


def player_detail():
    panel = mat("Panel", (0.018, 0.022, 0.035), 0.55, 0.6)
    trim = mat("Trim", (0.8, 0.84, 0.92), 0.16, 1.0)
    armor = mat("Armor", (0.42, 0.48, 0.6), 0.24, 0.95)
    cobalt = mat("Cobalt", (0.015, 0.09, 0.5), 0.18, 0.55, coat=1.0)
    frame = mat("Frame", (0.06, 0.07, 0.1), 0.26, 0.95)
    glow = bpy.data.materials["EngineGlow"]
    lamp = bpy.data.materials["Lamp"]
    dark = bpy.data.materials["Dark"]

    # Canopy: a bevelled metal frame and two slim ribs over the tinted glass.
    ring("canopy_frame", (0, 0.27, 0.145), (0.13, 0.365), 0.02, frame, segs=48)
    for y in (0.2, 0.36):
        k = math.sqrt(max(0.0, 1 - ((y - 0.27) / 0.36) ** 2))
        box("canopy_rib", (0, y, 0.125 + 0.13 * k - 0.003), (0.25 * k + 0.01, 0.016, 0.012), frame, 0.003)
    cyl("nose_probe", (0, 1.2, -0.03), 0.012, 0.16, trim, segs=10, r2=0.004)

    for side in (1, -1):
        # Nose: raised cheek armor with a dark seam.
        box("nose_cheek", (side * 0.075, 0.84, 0.07), (0.07, 0.36, 0.018), armor, 0.006, rot=(0, -side * 0.35, side * 0.1))
        strip("nose_seam", (0.125, 0.66), (0.06, 1.06), 0.01, 0.088, panel, side)
        # Dorsal armor behind the canopy with a cobalt spine stripe.
        box("dorsal_plate", (side * 0.1, -0.45, 0.16), (0.11, 0.36, 0.022), armor, 0.007)
        box("dorsal_inlay", (side * 0.1, -0.45, 0.173), (0.045, 0.28, 0.006), cobalt, 0.002)
        # Engine nacelles: heat-shield armor, cooling fins, intake lip, nozzle petals, cobalt inner ring.
        x = side * 0.34
        box("nacelle_armor", (x, -0.36, 0.165), (0.16, 0.3, 0.02), armor, 0.007)
        for k in range(5):
            box("fin", (x, -0.8 + k * 0.085, 0.168), (0.22, 0.024, 0.02), trim, 0.004)
        torus("intake_lip", (x, 0.07, 0.02), 0.062, 0.014, trim, segs=24, sides=8)
        for k in range(10):
            a = TAU * k / 10
            box("petal", (x + math.cos(a) * 0.124, -1.005, 0.02 + math.sin(a) * 0.124), (0.034, 0.08, 0.02), frame, 0.004, rot=(0, -a, 0))
        torus("inner_ring", (x, -0.998, 0.02), 0.072, 0.011, glow, segs=24, sides=6)
        # Wing plating is painted into the hull atlas; only raised trim is modelled here.
        droop = lambda xx: 0.07 * abs(xx) - 0.01
        strip("wing_band", (0.8, -0.3), (1.0, -0.66), 0.05, 0.04 + droop(0.9), cobalt, side, 0.01)
        strip("leading_edge", (0.24, 0.27), (1.1, -0.5), 0.022, 0.0, trim, side, 0.03)
        box("wing_root", (side * 0.25, -0.2, 0.075), (0.07, 0.78, 0.045), cobalt, 0.012)
        # Wingtip cannon: barrel bands, muzzle brake with slots, cyan muzzle lamp, pylon mount.
        tip = side * 1.14
        for y in (-0.62, -0.46, -0.3):
            cyl("barrel_band", (tip, y, -0.09), 0.056, 0.03, trim, segs=16)
        cyl("muzzle_brake", (tip, -0.02, -0.09), 0.04, 0.1, frame, segs=16)
        for k in range(3):
            box("brake_slot", (tip + side * 0.036, -0.04 + k * 0.025, -0.09), (0.012, 0.012, 0.03), panel, 0.002)
        cyl("cannon_mount", (tip, -0.66, -0.075), 0.05, 0.2, dark, axis="Z", segs=14)
        ball("tail_lamp", (side * 0.2, -0.9, 0.3), (0.014, 0.03, 0.014), lamp, 2)


def drone_detail():
    plate_m = mat("DronePlate", (0.42, 0.07, 0.11), 0.24, 0.85, coat=0.6)
    panel = mat("DronePanel", (0.012, 0.01, 0.016), 0.5, 0.7)
    amber = mat("DroneAmber", (1.0, 0.55, 0.08), 0.2, emit=(1.0, 0.42, 0.04), power=4.5)
    bone = bpy.data.materials["DroneTrim"]
    dark = bpy.data.materials["DroneDark"]
    eye = bpy.data.materials["DroneEye"]
    for side in (1, -1):
        # Layered carapace armor with dark seams.
        box("carapace_gap", (side * 0.2, 0.02, 0.196), (0.2, 0.56, 0.02), panel, 0.006, rot=(0, side * 0.42, 0))
        box("carapace_plate", (side * 0.2, 0.02, 0.206), (0.17, 0.52, 0.03), plate_m, 0.01, rot=(0, side * 0.42, 0))
        box("carapace_seam", (side * 0.2, 0.02, 0.224), (0.012, 0.46, 0.006), panel, 0.002, rot=(0, side * 0.42, 0))
        # Claw armor segments and a forward gun barrel under each claw tip.
        for (x, y, a) in ((0.46, -0.02, 0.2), (0.58, -0.24, 0.35), (0.68, -0.46, 0.45)):
            box("claw_plate", (side * x, y, 0.08 - 0.05 * x), (0.14, 0.13, 0.03), plate_m, 0.008, rot=(0, 0, -side * a))
        cyl("claw_gun", (side * 0.7, -0.62, -0.06), 0.032, 0.34, dark, segs=12)
        cyl("claw_gun_band", (side * 0.7, -0.72, -0.06), 0.04, 0.03, bone, segs=12)
        ball("claw_muzzle", (side * 0.7, -0.8, -0.06), (0.022, 0.02, 0.022), amber, 2)
        torus("drone_nozzle", (side * 0.17, 0.57, 0), 0.075, 0.018, bone, segs=20, sides=8)
        box("side_intake", (side * 0.36, 0.2, 0.02), (0.05, 0.18, 0.1), panel, 0.01, rot=(0, 0, side * 0.3))
    # Brow armor above the eye and a crimson sensor slit.
    box("brow", (0, -0.36, 0.15), (0.34, 0.12, 0.04), plate_m, 0.012, rot=(0.35, 0, 0))
    box("sensor_slit", (0, -0.4, 0.172), (0.2, 0.018, 0.01), eye, 0.003, rot=(0.35, 0, 0))
    for k in range(3):
        box("spine_ridge", (0, 0.2 + k * 0.12, 0.2 - k * 0.03), (0.1 - k * 0.02, 0.05, 0.05), plate_m, 0.008)


def boss_detail():
    plate_m = mat("BossPlate2", (0.36, 0.25, 0.42), 0.22, 0.95)
    panel = mat("BossPanel", (0.01, 0.008, 0.016), 0.5, 0.7)
    amber = mat("BossAmber", (1.0, 0.6, 0.1), 0.2, emit=(1.0, 0.45, 0.05), power=4.0)
    trim = mat("BossTrim", (0.58, 0.52, 0.62), 0.2, 1.0)
    armor = bpy.data.materials["BossArmor"]
    dark = bpy.data.materials["BossDark"]
    core = bpy.data.materials["BossCore"]
    # Segmented armor ring: bevelled plates sitting in dark panel gaps.
    for k in range(16):
        a = TAU * (k + 0.5) / 16
        x, y = math.cos(a) * 1.2, math.sin(a) * 0.88
        top = 0.34 * math.sqrt(max(0.05, 1 - (x / 1.7) ** 2 - (y / 1.25) ** 2))
        box("armor_gap", (x, y, top + 0.006), (0.4, 0.25, 0.02), panel, 0.006, rot=(0, 0, a + math.pi / 2))
        box("armor_seg", (x, y, top + 0.02), (0.35, 0.2, 0.035), plate_m, 0.01, rot=(0, 0, a + math.pi / 2))
    # Outer rim armor blocks.
    for k in range(24):
        a = TAU * k / 24
        x, y = math.cos(a) * 1.66, math.sin(a) * 1.21
        if y < -0.9:
            continue
        box("rim_block", (x, y, 0.0), (0.1, 0.16, 0.2), armor if k % 2 else dark, 0.012, rot=(0, 0, a))
    # Core housing: radial spokes and an amber halo.
    torus("core_halo", (0, -0.14, 0.47), 0.44, 0.025, amber, axis="Z", segs=48, sides=8)
    for k in range(6):
        a = TAU * k / 6
        box("core_spoke", (math.cos(a) * 0.56, -0.14 + math.sin(a) * 0.56, 0.4), (0.2, 0.05, 0.04), trim, 0.008, rot=(0, 0, a))
    # Bridge tower behind the core with amber slit windows.
    cyl("bridge", (0, 0.42, 0.5), 0.26, 0.2, plate_m, axis="Z", segs=8, r2=0.2, bevel=0.01)
    for k in range(4):
        a = TAU * k / 4 + 0.4
        box("bridge_window", (math.cos(a) * 0.225, 0.42 + math.sin(a) * 0.225, 0.52), (0.08, 0.08, 0.025), amber, 0.004, rot=(0, 0, a))
    for side in (1, -1):
        for k in range(4):
            box("pincer_rib", (side * (2.12 - k * 0.02), -0.1 - k * 0.24, 0.11), (0.2, 0.05, 0.03), trim, 0.006, rot=(0, 0, side * 0.08))
        cyl("heavy_cannon", (side * 0.8, -1.35, -0.12), 0.075, 0.7, dark, segs=16)
        for y in (-1.2, -1.5):
            cyl("heavy_band", (side * 0.8, y, -0.12), 0.088, 0.04, trim, segs=16)
        ball("heavy_muzzle", (side * 0.8, -1.71, -0.12), (0.05, 0.03, 0.05), core, 2)
        for x in (0.3, 0.9):
            cyl("engine_housing", (side * x, 1.02, 0.02), 0.12, 0.22, dark, segs=18)
            torus("engine_ring", (side * x, 1.14, 0.02), 0.1, 0.022, trim, segs=20, sides=8)
            ball("engine_core", (side * x, 1.13, 0.02), (0.075, 0.03, 0.075), amber, 2)


# ---------------------------------------------------------------- ships
def player():
    hull = mat("Hull", (0.62, 0.68, 0.78), 0.3, 0.85)
    dark = mat("Dark", (0.035, 0.045, 0.07), 0.42, 0.8)
    accent = mat("Accent", (0.95, 0.22, 0.02), 0.3, 0.45, coat=0.6)
    glass = mat("Canopy", (0.01, 0.16, 0.32), 0.04, 0.9, emit=(0.02, 0.35, 0.65), power=0.45, coat=1.0)
    glow = mat("EngineGlow", (0.2, 0.7, 1.0), 0.3, emit=(0.15, 0.65, 1.0), power=5.0)
    lamp = mat("Lamp", (0.3, 1.0, 0.85), 0.3, emit=(0.2, 1.0, 0.8), power=3.0)

    loft("fuselage", [(-0.86, 0.16, 0.11, 0.0), (-0.62, 0.25, 0.17, 0.0), (-0.2, 0.27, 0.19, 0.0), (0.25, 0.21, 0.165, 0.0),
                      (0.7, 0.13, 0.11, -0.01), (1.08, 0.055, 0.05, -0.025), (1.28, 0.008, 0.008, -0.035)], hull, power=0.75)
    loft("spine", [(-0.95, 0.07, 0.05, 0.17), (-0.6, 0.11, 0.09, 0.17), (-0.2, 0.09, 0.07, 0.17), (0.0, 0.02, 0.02, 0.16)], dark, segs=16)
    ball("canopy", (0, 0.27, 0.125), (0.125, 0.36, 0.13), glass, 4)
    loft("nose_stripe", [(0.62, 0.05, 0.012, 0.105), (0.9, 0.035, 0.01, 0.06), (1.12, 0.012, 0.006, 0.012)], accent, segs=12)
    plate("wing", [(0.2, 0.3), (0.55, -0.12), (1.12, -0.5), (1.16, -0.78), (0.92, -0.76), (0.55, -0.6), (0.2, -0.68)], -0.01, 0.07, hull, 0.016, 0.07)
    plate("wing_inlay", [(0.3, 0.02), (0.56, -0.24), (0.9, -0.48), (0.88, -0.6), (0.54, -0.44), (0.3, -0.48)], 0.005, 0.08, dark, 0.006, 0.07)
    plate("wing_stripe", [(0.82, -0.36), (0.98, -0.45), (1.02, -0.72), (0.9, -0.71)], 0.008, 0.082, accent, 0.006, 0.07)
    plate("canard", [(0.14, 0.78), (0.48, 0.48), (0.48, 0.38), (0.16, 0.48)], -0.03, 0.035, accent, 0.008)
    for side in (1, -1):
        x = side * 0.34
        loft("nacelle", [(-1.0, 0.115, 0.115, 0.0), (-0.86, 0.15, 0.15, 0.0), (-0.4, 0.145, 0.145, 0.0), (-0.1, 0.1, 0.1, 0.0), (0.04, 0.06, 0.06, 0.0)], dark, segs=24, cx=x, cz=0.02)
        loft("nacelle_cap", [(-0.6, 0.158, 0.158, 0.0), (-0.42, 0.155, 0.155, 0.0)], accent, segs=24, cx=x, cz=0.02)
        torus("nozzle", (x, -1.01, 0.02), 0.11, 0.028, hull)
        ball("exhaust", (x, -0.985, 0.02), (0.088, 0.03, 0.088), glow)
        loft("intake", [(0.02, 0.064, 0.064, 0.0), (0.075, 0.058, 0.058, 0.0)], hull, segs=20, cx=x, cz=0.02)
        tip = side * 1.14
        loft("gun", [(-0.82, 0.045, 0.045, 0.0), (-0.3, 0.05, 0.05, 0.0), (-0.24, 0.025, 0.025, 0.0), (0.06, 0.022, 0.022, 0.0)], dark, segs=14, cx=tip, cz=-0.09)
        ball("gun_tip", (tip, 0.075, -0.09), (0.03, 0.045, 0.03), lamp, 2)
        plate_fin = loft("fin", [(-0.95, 0.016, 0.17, 0.0), (-0.62, 0.016, 0.1, -0.04), (-0.4, 0.008, 0.02, -0.11)], accent, segs=8, cx=side * 0.2, cz=0.29)
        plate_fin.rotation_euler = (0, 0, 0)
        for k in range(3):
            ball("running", (side * (0.245 - k * 0.012), -0.15 - k * 0.17, 0.085), (0.017, 0.035, 0.017), lamp, 2)


def drone():
    shell = mat("DroneShell", (0.16, 0.025, 0.05), 0.3, 0.75, coat=0.5)
    dark = mat("DroneDark", (0.03, 0.022, 0.035), 0.4, 0.85)
    bone = mat("DroneTrim", (0.45, 0.4, 0.46), 0.32, 0.9)
    eye = mat("DroneEye", (1.0, 0.12, 0.05), 0.2, emit=(1.0, 0.1, 0.03), power=5.0)
    vein = mat("DroneVein", (0.9, 0.1, 0.8), 0.3, emit=(0.9, 0.08, 0.7), power=3.0)
    ball("body", (0, 0, 0), (0.42, 0.55, 0.23), shell, 4)
    ball("hood", (0, 0.12, 0.13), (0.27, 0.4, 0.17), dark, 3)
    ball("eye", (0, -0.47, 0.035), (0.14, 0.11, 0.1), eye, 3)
    torus("eye_ring", (0, -0.47, 0.035), 0.155, 0.035, bone)
    plate("claw", [(0.3, 0.14), (0.7, 0.04), (0.82, -0.82), (0.64, -0.46), (0.5, -0.24), (0.3, -0.26)], 0.0, 0.11, shell, 0.02, 0.05)
    plate("claw_edge", [(0.66, 0.02), (0.74, 0.0), (0.8, -0.66), (0.72, -0.52)], 0.0, 0.13, bone, 0.008, 0.05)
    plate("vein", [(0.38, 0.06), (0.64, 0.0), (0.66, -0.12), (0.4, -0.05)], 0.048, 0.03, vein, 0.004, 0.05)
    plate("tail", [(0.12, 0.34), (0.46, 0.66), (0.36, 0.34), (0.3, 0.1)], 0.02, 0.06, dark, 0.012)
    for side in (1, -1):
        loft("thruster", [(0.3, 0.09, 0.09, 0.0), (0.58, 0.075, 0.075, 0.0)], dark, segs=14, cx=side * 0.17)
        ball("thrust_glow", (side * 0.17, 0.585, 0), (0.055, 0.025, 0.055), vein, 2)
    for k in range(3):
        ball("spine_light", (0, -0.1 + k * 0.18, 0.29 - k * 0.012), (0.03, 0.05, 0.03), vein, 2)


def mothership():
    armor = mat("BossArmor", (0.11, 0.075, 0.17), 0.34, 0.85)
    plates = mat("BossPlate", (0.3, 0.2, 0.34), 0.3, 0.85)
    dark = mat("BossDark", (0.025, 0.02, 0.035), 0.45, 0.8)
    core = mat("BossCore", (1.0, 0.25, 0.35), 0.15, emit=(1.0, 0.08, 0.2), power=4.0)
    ports = mat("BossLights", (0.3, 1.0, 0.45), 0.3, emit=(0.25, 1.0, 0.35), power=3.5)
    ball("disc", (0, 0, 0), (1.7, 1.25, 0.34), armor, 5)
    torus("rim", (0, 0, 0), 1.0, 0.085, dark, axis="Z", segs=72)
    bpy.context.scene.collection.objects["rim"].scale = (1.68, 1.23, 1)
    ball("dome", (0, 0.05, 0.22), (0.78, 0.66, 0.34), plates, 4)
    ball("core", (0, -0.14, 0.46), (0.3, 0.3, 0.22), core, 4)
    torus("core_ring", (0, -0.14, 0.45), 0.36, 0.055, dark, axis="Z")
    for k in range(10):
        a = TAU * k / 10
        x, y = math.cos(a), math.sin(a)
        ball("port", (x * 1.45, y * 1.06, 0.2), (0.07, 0.07, 0.05), ports, 2)
        ball("pod", (math.cos(a + TAU / 20) * 1.16, math.sin(a + TAU / 20) * 0.86, 0.23), (0.2, 0.15, 0.09), plates, 2)
    plate("pincer", [(1.3, 0.2), (2.2, 0.06), (2.34, -1.3), (2.02, -0.86), (1.8, -0.46), (1.25, -0.44)], 0.0, 0.2, armor, 0.04)
    plate("pincer_trim", [(2.04, 0.0), (2.18, -0.02), (2.28, -1.06), (2.14, -0.88)], 0.0, 0.23, plates, 0.015)
    for side in (1, -1):
        for x in (0.55, 1.05):
            loft("cannon", [(-1.45, 0.055, 0.055, 0.0), (-1.05, 0.065, 0.065, 0.0), (-0.95, 0.12, 0.11, 0.0), (-0.6, 0.14, 0.12, 0.0)], dark, segs=14, cx=side * x, cz=0.04)
            ball("muzzle", (side * x, -1.46, 0.04), (0.05, 0.04, 0.05), core, 2)
        ball("engine", (side * 0.6, 1.12, 0.04), (0.2, 0.08, 0.12), ports, 3)


# ---------------------------------------------------------------- hero detail


def tube(name, points, radius, material, sides=8, smooth_steps=6):
    """A pipe or conduit swept along a smoothed polyline."""
    pts = [Vector(p) for p in points]
    path = []
    for i in range(len(pts) - 1):
        a, b, c, d = pts[max(i - 1, 0)], pts[i], pts[i + 1], pts[min(i + 2, len(pts) - 1)]
        for k in range(smooth_steps):
            t = k / smooth_steps
            path.append(0.5 * ((2 * b) + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    path.append(pts[-1])
    bm = bmesh.new()
    rings = []
    for i, p in enumerate(path):
        tangent = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
        side = tangent.orthogonal().normalized() if i == 0 else (side - tangent * side.dot(tangent)).normalized()
        up = tangent.cross(side)
        rings.append([bm.verts.new(p + (side * math.cos(TAU * k / sides) + up * math.sin(TAU * k / sides)) * radius) for k in range(sides)])
    for p, q in zip(rings, rings[1:]):
        for k in range(sides):
            j = (k + 1) % sides
            bm.faces.new((p[k], p[j], q[j], q[k]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    return obj(name, bm, material, angle=60)


def surface(x, y, above=5.0):
    """Height and normal of the model under a top view point."""
    deps = bpy.context.evaluated_depsgraph_get()
    hit, location, normal, *_ = bpy.context.scene.ray_cast(deps, Vector((x, y, above)), Vector((0, 0, -1)))
    return (location, normal) if hit else (None, None)


def player_hero():
    frame, trim, dark, armor = (bpy.data.materials[n] for n in ("Frame", "Trim", "Dark", "Armor"))
    accent, lamp, glow = (bpy.data.materials[n] for n in ("Accent", "Lamp", "EngineGlow"))
    for side in (1, -1):
        x = side * 0.34
        # Turbine vanes and a hot centre cone inside each thruster bell.
        for k in range(12):
            a = TAU * k / 12
            box("vane", (x + math.cos(a) * 0.05, -1.012, 0.02 + math.sin(a) * 0.05), (0.066, 0.008, 0.008), frame, 0.002, rot=(0, -a, 0))
        cyl("cone", (x, -1.03, 0.02), 0.03, 0.06, trim, segs=16, r2=0.004)
        torus("bell_lip", (x, -1.05, 0.02), 0.118, 0.01, trim, segs=32, sides=6)
        # Coolant pipes running along each nacelle.
        tube("pipe", [(x + side * 0.12, -0.82, 0.1), (x + side * 0.155, -0.55, 0.06), (x + side * 0.152, -0.2, 0.05), (x + side * 0.09, 0.0, 0.04)], 0.011, frame)
        tube("pipe2", [(x - side * 0.1, -0.84, 0.12), (x - side * 0.12, -0.5, 0.12), (x - side * 0.08, -0.14, 0.11)], 0.009, trim)
        # Missiles on under wing pylons, tips showing past the leading edge.
        for mx, my in ((0.6, -0.14), (0.8, -0.3)):
            z = -0.1 - mx * 0.04
            cyl("missile", (side * mx, my - 0.1, z), 0.028, 0.34, armor, segs=16)
            cyl("warhead", (side * mx, my + 0.11, z), 0.028, 0.08, accent, segs=16, r2=0.004)
            box("pylon", (side * mx, my - 0.12, z + 0.04), (0.02, 0.14, 0.06), dark, 0.004)
            for k in range(4):
                a = TAU * k / 4 + math.pi / 4
                box("tailfin", (side * mx + math.cos(a) * 0.035, my - 0.25, z + math.sin(a) * 0.035), (0.04, 0.05, 0.005), trim, 0.001, rot=(0, -a, 0))
        # Thrust vectoring quads and intake scoops.
        for y, z in ((0.66, 0.06), (-0.66, 0.15)):
            box("rcs", (side * (0.12 if y > 0 else 0.22), y, z), (0.04, 0.07, 0.03), frame, 0.008)
            for k in (-1, 1):
                cyl("rcs_nozzle", (side * (0.12 if y > 0 else 0.22), y + k * 0.018, z + 0.018), 0.009, 0.014, dark, axis="Z", segs=10, r2=0.012)
        box("scoop", (side * 0.2, 0.06, 0.13), (0.07, 0.16, 0.05), dark, 0.016)
        for k in range(3):
            box("scoop_slat", (side * 0.2, 0.02 + k * 0.035, 0.158), (0.05, 0.008, 0.006), trim, 0.001)
        tube("wing_conduit", [(side * 0.28, -0.56, 0.03), (side * 0.52, -0.54, 0.0), (side * 0.8, -0.66, -0.02), (side * 1.08, -0.68, -0.06)], 0.01, frame)
        for k in range(3):
            box("flap", (side * (0.42 + k * 0.2), -0.66 - k * 0.04, -0.012 - k * 0.012), (0.17, 0.06, 0.016), dark, 0.004, rot=(0, 0, -side * 0.2))
    # Sensor blister, antenna and a dorsal vent stack behind the cockpit.
    ball("sensor", (0, -0.64, 0.25), (0.045, 0.09, 0.03), frame, 3)
    tube("antenna", [(0, -0.8, 0.22), (0, -0.92, 0.36), (0, -1.02, 0.4)], 0.006, trim)
    ball("antenna_tip", (0, -1.02, 0.4), (0.012, 0.012, 0.012), lamp, 2)
    for k in range(5):
        box("dorsal_vent", (0, -0.14 - k * 0.04, 0.245 - k * 0.001), (0.09 - k * 0.006, 0.016, 0.016), frame, 0.003)


def drone_hero():
    shell, dark, bone = (bpy.data.materials[n] for n in ("DroneShell", "DroneDark", "DroneTrim"))
    vein, amber = bpy.data.materials["DroneVein"], bpy.data.materials["DroneAmber"]
    plate_m = bpy.data.materials["DronePlate"]
    for side in (1, -1):
        tube("reactor_line", [(side * 0.08, -0.3, 0.215), (side * 0.13, -0.08, 0.275), (side * 0.11, 0.2, 0.3), (side * 0.17, 0.46, 0.16)], 0.014, vein)
        tube("cable", [(side * 0.24, 0.3, 0.2), (side * 0.42, 0.3, 0.1), (side * 0.56, 0.02, 0.07)], 0.022, dark)
        # Mandible prongs flanking the eye.
        tube("mandible", [(side * 0.17, -0.38, -0.02), (side * 0.24, -0.58, -0.03), (side * 0.13, -0.72, -0.02)], 0.028, bone)
        cyl("mandible_tip", (side * 0.12, -0.74, -0.02), 0.026, 0.07, bone, segs=10, r2=0.002)
        for k in range(3):
            spike = cyl("spike", (side * (0.3 + k * 0.03), 0.22 + k * 0.13, 0.14 - k * 0.03), 0.028, 0.2, bone, segs=8, r2=0.002)
        box("shoulder", (side * 0.4, 0.06, 0.1), (0.14, 0.26, 0.09), plate_m, 0.03, rot=(0, side * 0.35, side * 0.12))
        for k in range(3):
            box("gill", (side * 0.4, -0.02 + k * 0.06, 0.155), (0.09, 0.022, 0.012), vein if k == 1 else dark, 0.004, rot=(0, side * 0.35, side * 0.12))
        for k in range(6):
            a = TAU * k / 6
            box("nozzle_petal", (side * 0.17 + math.cos(a) * 0.078, 0.6, math.sin(a) * 0.078), (0.03, 0.06, 0.016), dark, 0.003, rot=(0, -a, 0))
    for k in range(4):
        cyl("dorsal_spike", (0, -0.02 + k * 0.14, 0.33 - k * 0.025), 0.03, 0.11 - k * 0.012, bone, axis="Z", segs=8, r2=0.002)


def boss_hero():
    armor, plates, dark = (bpy.data.materials[n] for n in ("BossArmor", "BossPlate", "BossDark"))
    trim, plate2 = bpy.data.materials["BossTrim"], bpy.data.materials["BossPlate2"]
    core, ports, amber = (bpy.data.materials[n] for n in ("BossCore", "BossLights", "BossAmber"))
    rng = random.Random(29)
    # City-like surface greebling, mirrored, sitting on the real hull surface.
    bpy.context.view_layer.update()
    spots = []
    for _ in range(900):
        x, y = rng.uniform(0.05, 1.6), rng.uniform(-1.15, 1.15)
        if math.hypot(x, y + 0.14) < 0.62 or (x / 1.62) ** 2 + (y / 1.18) ** 2 > 0.95:
            continue
        if any(math.hypot(x - sx, y - sy) < 0.105 for sx, sy, *_ in spots):
            continue
        location, normal = surface(x, y)
        if location is None or normal.z < 0.55:
            continue
        spots.append((x, y, location.z, rng.random(), rng.uniform(0, 1), rng.uniform(0, 1)))
        if len(spots) >= 90:
            break
    for x, y, z, kind, a, b in spots:
        for side in (1, -1):
            at = (side * x, y, z + 0.008)
            if kind < 0.45:
                box("greeble", at, (0.05 + a * 0.08, 0.04 + b * 0.09, 0.035), (armor, plate2, dark)[int(a * 2.99)], 0.008)
            elif kind < 0.62:
                cyl("vent_pod", at, 0.028 + a * 0.028, 0.05, trim if a > 0.5 else dark, axis="Z", segs=14, bevel=0.006)
                cyl("vent_hole", (at[0], at[1], at[2] + 0.027), 0.018 + a * 0.016, 0.008, dark, axis="Z", segs=14)
            elif kind < 0.8:
                for k in range(3):
                    box("louvre", (at[0], at[1] + (k - 1) * 0.03, at[2]), (0.09 + a * 0.05, 0.014, 0.022), trim, 0.003)
            elif kind < 0.92:
                box("window_base", at, (0.11, 0.035, 0.024), dark, 0.005)
                box("window", (at[0], at[1], at[2] + 0.012), (0.085, 0.012, 0.006), amber, 0.001)
            else:
                cyl("mast_base", at, 0.02, 0.03, dark, axis="Z", segs=10)
                cyl("mast", (at[0], at[1], at[2] + 0.09), 0.007, 0.17, trim, axis="Z", segs=8, r2=0.003)
                ball("mast_lamp", (at[0], at[1], at[2] + 0.18), (0.016, 0.016, 0.016), core, 2)
    # Twin barrel turrets.
    for x, y in ((0.9, -0.5), (1.3, 0.28), (0.55, 0.72)):
        location, _ = surface(x, y)
        z = (location.z if location else 0.3) + 0.04
        for side in (1, -1):
            cyl("turret_ring", (side * x, y, z - 0.02), 0.15, 0.05, dark, axis="Z", segs=28, bevel=0.01)
            cyl("turret", (side * x, y, z + 0.025), 0.11, 0.08, plate2, axis="Z", segs=8, r2=0.08, bevel=0.012)
            for k in (-1, 1):
                cyl("turret_barrel", (side * x + k * 0.04, y - 0.17, z + 0.035), 0.02, 0.26, trim, segs=12)
                cyl("turret_muzzle", (side * x + k * 0.04, y - 0.31, z + 0.035), 0.028, 0.045, dark, segs=12)
            ball("turret_eye", (side * x, y + 0.02, z + 0.07), (0.022, 0.022, 0.016), core, 2)
    # Reactor conduits feeding the core, and radiator fins at the stern.
    for side in (1, -1):
        for start in ((0.3, 1.0), (0.95, 0.82), (1.42, -0.1)):
            path = []
            for k in range(6):
                t = k / 5
                x = start[0] * (1 - t) + 0.34 * t * (start[0] / math.hypot(*start))
                y = start[1] * (1 - t) - 0.14 * t + 0.34 * t * (start[1] / math.hypot(*start))
                location, _ = surface(side * x, y)
                path.append((side * x, y, (location.z if location else 0.3) + 0.012))
            tube("conduit_sleeve", path, 0.038, dark, sides=10)
            tube("conduit_glow", [(px, py, pz + 0.033) for px, py, pz in path], 0.012, core, sides=6)
        for k in range(7):
            box("radiator", (side * (0.16 + k * 0.13), 1.18 - k * k * 0.006, 0.03), (0.045, 0.26, 0.2 - k * 0.014), trim if k % 2 else dark, 0.008)
        tube("pincer_line", [(side * 1.45, 0.1, 0.16), (side * 1.9, -0.05, 0.15), (side * 2.16, -0.5, 0.13), (side * 2.24, -1.05, 0.11)], 0.02, core)
        tube("pincer_pipe", [(side * 1.4, -0.22, 0.15), (side * 1.82, -0.36, 0.14), (side * 2.02, -0.74, 0.13)], 0.032, dark)
    for k in range(48):
        a = TAU * k / 48
        ball("rim_light", (math.cos(a) * 1.74, math.sin(a) * 1.275, 0.0), (0.022, 0.022, 0.018), amber if k % 6 == 0 else trim, 1)


# ---------------------------------------------------------------- texturing

# linear color, roughness, metalness, painted, has armor panels
PALETTES = {
    "Player": {
        "Hull": ((0.56, 0.6, 0.68), 0.36, 0.72, 1.0, 1), "Dark": ((0.05, 0.062, 0.09), 0.42, 0.8, 0.7, 1),
        "Accent": ((0.82, 0.17, 0.012), 0.33, 0.3, 1.0, 1), "Panel": ((0.02, 0.024, 0.036), 0.55, 0.6, 0.0, 0),
        "Trim": ((0.74, 0.77, 0.84), 0.24, 1.0, 0.0, 0), "Armor": ((0.33, 0.38, 0.5), 0.3, 0.85, 0.7, 1),
        "Cobalt": ((0.012, 0.075, 0.44), 0.24, 0.5, 1.0, 1), "Frame": ((0.075, 0.085, 0.115), 0.32, 0.95, 0.0, 0),
    },
    "Drone": {
        "DroneShell": ((0.23, 0.022, 0.05), 0.3, 0.72, 0.9, 1), "DroneDark": ((0.045, 0.032, 0.052), 0.4, 0.85, 0.3, 1),
        "DroneTrim": ((0.5, 0.42, 0.44), 0.32, 0.95, 0.0, 0), "DronePlate": ((0.42, 0.045, 0.075), 0.27, 0.7, 1.0, 1),
        "DronePanel": ((0.014, 0.012, 0.018), 0.5, 0.7, 0.0, 0),
    },
    "Boss": {
        "BossArmor": ((0.14, 0.095, 0.21), 0.34, 0.85, 0.7, 1), "BossPlate": ((0.3, 0.2, 0.36), 0.3, 0.85, 0.8, 1),
        "BossDark": ((0.035, 0.03, 0.048), 0.44, 0.8, 0.2, 0), "BossPlate2": ((0.4, 0.28, 0.46), 0.26, 0.9, 0.8, 1),
        "BossPanel": ((0.012, 0.01, 0.018), 0.5, 0.7, 0.0, 0), "BossTrim": ((0.55, 0.49, 0.6), 0.24, 1.0, 0.0, 0),
    },
}


def text_mask(text, size=256):
    from PIL import Image, ImageDraw, ImageFont
    font = None
    for path in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"):
        if os.path.exists(path):
            font = ImageFont.truetype(path, int(size * 0.8))
            break
    font = font or ImageFont.load_default(size * 0.8)
    box_ = font.getbbox(text)
    im = Image.new("L", (box_[2] - box_[0] + 8, box_[3] - box_[1] + 8), 0)
    ImageDraw.Draw(im).text((4 - box_[0], 4 - box_[1]), text, fill=255, font=font)
    return np.asarray(im, np.float32)[::-1] / 255.0


def stamp(p, n, mask, center, height):
    """Top view projected decal: 0..1 coverage for each texel."""
    h, w = mask.shape
    width = height * w / h
    u = (p[:, 0] - center[0]) / width + 0.5
    v = (p[:, 1] - center[1]) / height + 0.5
    inside = (u > 0) & (u < 1) & (v > 0) & (v < 1) & (n[:, 2] > 0.6)
    out = np.zeros(len(p), np.float32)
    out[inside] = mask[(v[inside] * (h - 1)).astype(int), (u[inside] * (w - 1)).astype(int)]
    return out


def player_decals(p, n, base, rough, metal, lay):
    ax = np.abs(p[:, 0])
    top = n[:, 2] > 0.5
    white = np.array([0.78, 0.8, 0.84], np.float32)
    ink = np.zeros(len(p), np.float32)
    ink = np.maximum(ink, stamp(p, n, text_mask("07"), (0.66, -0.36), 0.17))
    ink = np.maximum(ink, stamp(p, n, text_mask("GA-7 BLITZ"), (-0.68, -0.38), 0.062))
    ink = np.maximum(ink, stamp(p, n, text_mask("NO STEP"), (-0.62, -0.53), 0.034))
    ink = np.maximum(ink, stamp(p, n, text_mask("NO STEP"), (0.62, -0.53), 0.034))
    base = tx.mix(base, white, ink * 0.92)
    metal = metal * (1 - ink * 0.7)
    # Twin white recognition bars across each wing and a roundel on the port wing.
    bars = top & (ax > 0.42) & (ax < 1.1) & ((np.abs(p[:, 1] + 0.62 * ax - 0.02) < 0.012) | (np.abs(p[:, 1] + 0.62 * ax + 0.025) < 0.007))
    base[bars] = base[bars] * 0.2 + white * 0.8
    r = np.hypot(p[:, 0] + 0.56, p[:, 1] + 0.2)
    for radius, color in ((0.082, (0.8, 0.82, 0.86)), (0.062, (0.01, 0.06, 0.4)), (0.032, (0.9, 0.22, 0.01))):
        base[top & (r < radius)] = color
    # Hazard chevrons at the wing roots and intake mouths.
    zone = top & (((ax > 0.2) & (ax < 0.29) & (p[:, 1] > -0.02) & (p[:, 1] < 0.16)) | ((np.abs(ax - 0.34) < 0.11) & (np.abs(p[:, 1] + 0.06) < 0.035)))
    stripes = np.mod((ax + p[:, 1]) / 0.044, 1.0) < 0.5
    base[zone & stripes] = (0.95, 0.55, 0.01)
    base[zone & ~stripes] = (0.012, 0.012, 0.014)
    metal[zone] = 0.2
    rough[zone] = 0.4
    return base, rough, metal


def boss_decals(p, n, base, rough, metal, lay):
    top = n[:, 2] > 0.35
    r = np.hypot(p[:, 0], p[:, 1] + 0.14)
    zone = top & (r > 0.62) & (r < 0.7)
    angle = np.arctan2(p[:, 1] + 0.14, p[:, 0])
    stripes = np.mod(angle * 9 + r * 14, 1.0) < 0.5
    base[zone & stripes] = (0.75, 0.3, 0.01)
    base[zone & ~stripes] = (0.012, 0.01, 0.014)
    metal[zone] = 0.3
    crimson = np.array([0.45, 0.015, 0.04], np.float32)
    band = top & (np.abs(np.abs(p[:, 0]) - 1.02 - 0.18 * np.abs(p[:, 1])) < 0.035)
    base[band] = base[band] * 0.25 + crimson * 0.75
    ink = np.maximum(stamp(p, n, text_mask("IX"), (1.22, -0.2), 0.24), stamp(p, n, text_mask("IX"), (-1.22, -0.2), 0.24))
    base = tx.mix(base, np.array([0.7, 0.62, 0.66], np.float32), ink * 0.85)
    return base, rough, metal


def player_heat(p):
    ax = np.abs(p[:, 0])
    near = tx.smooth(0.22, 0.1, np.abs(ax - 0.34))
    return tx.smooth(-0.74, -1.04, p[:, 1]) * near


def select_only(objects):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]


def join(objects, name):
    select_only(objects)
    if len(objects) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = o.data.name = name
    return o


def finish_ship(label, size, cell, unit, decals=None, heat=None, coat=0.0):
    """Bake every painted part into one PBR atlas and keep glowing parts as their own materials."""
    palette = PALETTES[label]
    everything = [o for o in bpy.context.scene.collection.objects if o.type == "MESH"]
    select_only(everything)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    hull = join([o for o in everything if o.data.materials[0].name in palette], label + "_Hull")
    glowing = {}
    for o in list(bpy.context.scene.collection.objects):
        if o != hull and o.type == "MESH":
            glowing.setdefault(o.data.materials[0].name, []).append(o)
    others = [join(objects, label + "_" + name) for name, objects in glowing.items()]
    for o in others:
        o.hide_render = True

    unwrap_names = [slot.material.name for slot in hull.material_slots]
    keys = {name: i + 1 for i, name in enumerate(palette)}
    tx.unwrap(hull)
    for o in others:
        o.hide_render = False
    maps = tx.bake_maps(hull, size, {i: keys[name] / 32 for i, name in enumerate(unwrap_names)},
                        bevel_radius=0.014 * unit, ao_distance=0.28 * unit)
    painted = tx.paint_hull(maps, size, {keys[name]: palette[name] for name in palette}, cell, unit, decals, heat)
    base = tx.image(label + "_base", painted[0], size, color=True)
    orm = tx.image(label + "_orm", painted[1], size, shrink=2)
    normal = tx.image(label + "_normal", painted[2], size)
    material = tx.textured_material(label + "_PBR", base, orm, normal, coat=coat)
    hull.data.materials.clear()
    hull.data.materials.append(material)
    for polygon in hull.data.polygons:
        polygon.material_index = 0
    return hull


def canopy_glass(size=512):
    """Tinted cockpit glass with a glowing heads up display painted into its emissive map."""
    canopy = bpy.data.objects.get("Player_Canopy")
    tx.unwrap(canopy, 0.004)
    maps = tx.bake_maps(canopy, size, {0: 1 / 32}, ao_samples=4)
    p = maps["position"].astype(np.float32)
    x, y = p[:, 0], p[:, 1]
    lift = tx.smooth(0.125, 0.255, p[:, 2])
    base = tx.mix(np.array([0.004, 0.03, 0.07], np.float32)[None], np.array([0.02, 0.2, 0.34], np.float32)[None], lift)
    glow = np.zeros((len(p), 3), np.float32)
    cyan = np.array([0.15, 0.85, 1.0], np.float32)
    orange = np.array([1.0, 0.45, 0.05], np.float32)

    def line(distance, width):
        return 1 - tx.smooth(width * 0.5, width, np.abs(distance))

    r = np.hypot(x, (y - 0.36) * 0.75)
    hud = line(r - 0.045, 0.005) + line(r - 0.012, 0.004)
    hud += line(x, 0.0025) * (np.abs(y - 0.36) < 0.11) * (r > 0.05)
    for k in range(4):
        hud += line(y - (0.14 + k * 0.035), 0.005) * (np.abs(np.abs(x) - 0.045) < 0.028 - k * 0.004)
    glow += cyan * np.clip(hud, 0, 1)[:, None]
    # Instrument cluster glow deep in the cockpit.
    for cx, cy, color in ((0.038, 0.09, orange), (-0.038, 0.09, cyan), (0.0, 0.055, cyan)):
        d = np.hypot(x - cx, y - cy)
        glow += color * (np.exp(-(d / 0.022) ** 2) * 0.9)[:, None]
    glow += cyan * (tx.smooth(0.55, 1.0, 1 - np.abs(x) / 0.13) * tx.smooth(0.4, 0.0, lift) * 0.1)[:, None]
    orm = np.tile(np.array([1.0, 0.07, 0.85], np.float32), (len(p), 1))
    flat = np.tile(np.array([0.5, 0.5, 1.0], np.float32), (len(p), 1))
    material = tx.textured_material("Canopy_PBR", tx.image("canopy_base", tx.srgb(base), size, True), tx.image("canopy_orm", orm, size),
                                    tx.image("canopy_normal", flat, size), emissive=tx.image("canopy_glow", tx.srgb(glow), size, True),
                                    emissive_strength=2.4, coat=1.0)
    canopy.data.materials.clear()
    canopy.data.materials.append(material)


# ---------------------------------------------------------------- asteroids


def rock_height(d, seed):
    """Radius of the asteroid surface along unit directions, with its crater and rim masks."""
    offset = np.array([seed * 3.1, seed * 1.7, seed * 5.3], np.float32)
    q = d.astype(np.float32) + offset

    def ridged(scale, octaves, s):
        return 1 - np.abs(tx.fbm(q * scale, octaves, s) * 2 - 1)

    height = 1.0 + (tx.fbm(q * 1.15, 3, seed) - 0.5) * 0.7
    height += (ridged(1.9, 3, seed + 3) - 0.78) * 0.22
    height += (ridged(4.6, 3, seed + 5) - 0.78) * 0.085
    height += (ridged(12.0, 3, seed + 7) - 0.78) * 0.028
    height += (tx.fbm(q * 34.0, 2, seed + 9) - 0.5) * 0.012
    rng = np.random.default_rng(seed * 101)
    bowl = np.zeros(len(d), np.float32)
    rim = np.zeros(len(d), np.float32)
    warp = (tx.fbm(q * 5.0, 2, seed + 11) - 0.5) * 0.3
    for count, low, high in ((8, 0.3, 0.55), (26, 0.12, 0.26), (90, 0.04, 0.09)):
        for _ in range(count):
            c = rng.normal(size=3).astype(np.float32)
            c /= np.linalg.norm(c)
            size = rng.uniform(low, high)
            r = np.linalg.norm(d - c, axis=1) / size * (1 + warp)
            near = r < 1.7
            x = r[near]
            inner = np.where(x < 1.0, 1 - x * x, 0)
            lip = np.exp(-((x - 1.08) / 0.2) ** 2)
            height[near] += size * (-0.34 * inner + 0.1 * lip)
            bowl[near] = np.maximum(bowl[near], inner)
            rim[near] = np.maximum(rim[near], lip * min(1.0, size * 4))
    return np.clip(height, 0.6, 1.36).astype(np.float32), bowl, rim


def rock_mesh(name, seed, subdivisions):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=1.0)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    co = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get("co", co)
    d = co.reshape(-1, 3)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    height = rock_height(d, seed)[0]
    mesh.vertices.foreach_set("co", (d * height[:, None]).ravel())
    mesh.shade_smooth()
    mesh.update()
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


def asteroid(seed, size=1024):
    low = rock_mesh("Asteroid%d" % seed, seed, 5)
    high = rock_mesh("High%d" % seed, seed, 8)
    blank = bpy.data.materials.new("high%d" % seed)
    blank.use_nodes = True
    high.data.materials.append(blank)
    tx.unwrap(low, 0.004)
    bake_mat = bpy.data.materials.new("low%d" % seed)
    bake_mat.use_nodes = True
    low.data.materials.append(bake_mat)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("bake")
    scene.world.light_settings.distance = 0.35
    maps = {}

    def run(name, kind, samples):
        kept = tx.cached(low.name, name, size)
        if kept is not None:
            maps[name] = kept
            return
        img = tx._bake_image(name, size)
        nt = bake_mat.node_tree
        for node in [n for n in nt.nodes if n.type == "TEX_IMAGE"]:
            nt.nodes.remove(node)
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.nodes.active = tex
        scene.cycles.samples = samples
        select_only([low, high])
        high.select_set(True)
        bpy.context.view_layer.objects.active = low
        bpy.ops.object.bake(type=kind, use_selected_to_active=True, cage_extrusion=0.1, max_ray_distance=0.25, margin=8, normal_space="TANGENT")
        maps[name] = tx._read(img)[:, :, :3].reshape(-1, 3).copy()
        bpy.data.images.remove(img)
        tx.keep(low.name, name, size, maps[name])

    nt = blank.node_tree
    nt.nodes.clear()
    output, emit, geo = (nt.nodes.new(k) for k in ("ShaderNodeOutputMaterial", "ShaderNodeEmission", "ShaderNodeNewGeometry"))
    nt.links.new(geo.outputs["Position"], emit.inputs["Color"])
    nt.links.new(emit.outputs[0], output.inputs["Surface"])
    run("position", "EMIT", 1)
    nt.nodes.clear()
    output, bsdf = nt.nodes.new("ShaderNodeOutputMaterial"), nt.nodes.new("ShaderNodeBsdfDiffuse")
    nt.links.new(bsdf.outputs[0], output.inputs["Surface"])
    run("normal", "NORMAL", 4)
    run("ao", "AO", 48)
    bpy.data.objects.remove(high)

    p = maps["position"].astype(np.float32)
    radius = np.maximum(np.linalg.norm(p, axis=1), 1e-5)
    d = p / radius[:, None]
    _, bowl, rim = rock_height(d, seed)
    ao = np.clip(maps["ao"][:, 0], 0, 1)
    broad = tx.fbm(p * 1.8, 4, seed + 50)
    grain = tx.fbm(p * 13.0, 4, seed + 51)
    speckle = tx.fbm(p * 55.0, 2, seed + 52)
    tones = [((0.075, 0.058, 0.047), (0.27, 0.2, 0.14)), ((0.055, 0.056, 0.066), (0.2, 0.19, 0.2)), ((0.09, 0.052, 0.036), (0.3, 0.18, 0.11))]
    cold, warm = (np.array(c, np.float32)[None] for c in tones[(seed - 1) % 3])
    base = tx.mix(cold, warm, tx.smooth(0.34, 0.68, broad)) * np.ones((len(p), 1), np.float32)
    base *= (0.62 + 0.76 * grain)[:, None] * (0.8 + 0.4 * speckle)[:, None]
    base = tx.mix(base, np.array([0.42, 0.36, 0.3], np.float32), rim * 0.45 * (0.4 + grain))
    base *= (1 - 0.34 * bowl)[:, None]
    base *= (0.35 + 0.65 * ao)[:, None]
    # Mineral veins and glinting metallic flecks.
    vein = 1 - np.abs(tx.fbm(p * 2.6, 4, seed + 60) * 2 - 1)
    vein = tx.smooth(0.975, 0.997, vein) * tx.smooth(0.5, 0.64, tx.fbm(p * 1.4, 2, seed + 61))
    fleck = tx.smooth(0.82, 0.88, tx.vnoise(p * 42.0, seed + 62)) * tx.smooth(0.52, 0.66, tx.fbm(p * 3.0, 2, seed + 63))
    ore = np.array([(0.22, 0.75, 0.95), (0.62, 0.42, 1.0), (1.0, 0.56, 0.14)][(seed - 1) % 3], np.float32)
    base = tx.mix(base, ore * 0.62, np.clip(vein * 0.6 + fleck * 0.9, 0, 1))
    rough = np.clip(0.9 - 0.16 * grain + (speckle - 0.5) * 0.2 - 0.55 * fleck - 0.4 * vein, 0.18, 0.97)
    metal = np.clip(0.05 + 0.85 * fleck + 0.6 * vein, 0, 1)
    glint = ore[None] * np.clip(vein * 0.16 + fleck * 0.22, 0, 1)[:, None]
    material = tx.textured_material(
        "Rock%d" % seed, tx.image("rock%d_base" % seed, tx.srgb(base), size, True), tx.image("rock%d_orm" % seed, np.stack([ao, rough, metal], 1), size, shrink=2),
        tx.image("rock%d_normal" % seed, maps["normal"], size), emissive=tx.image("rock%d_glow" % seed, tx.srgb(glint), size, True, shrink=2), emissive_strength=1.0)
    low.data.materials.clear()
    low.data.materials.append(material)
    low.location = ((seed - 2) * 3.0, 0, 0)
    return low


SHIPS = (
    ("Player", player, player_detail, player_hero, dict(size=2048, cell=(0.21, 0.28), unit=1.0, decals=player_decals, heat=player_heat, coat=0.45)),
    ("Drone", drone, drone_detail, drone_hero, dict(size=1024, cell=(0.17, 0.2), unit=1.1, coat=0.35)),
    ("Boss", mothership, boss_detail, boss_hero, dict(size=2048, cell=(0.34, 0.42), unit=1.9, decals=boss_decals)),
)


def models(only=None):
    for label, build, detail, hero, options in SHIPS:
        if only and only != label.lower():
            continue
        clear()
        build()
        detail()
        hero()
        finish_ship(label, **options)
        if label == "Player":
            canopy_glass()
        export("galaxy-%s.glb" % label.lower())
    if only and only != "asteroids":
        return
    clear()
    for seed in (1, 2, 3):
        asteroid(seed)
    export("galaxy-asteroids.glb")


# ---------------------------------------------------------------- review renders
def camera(location, target, lens):
    cam = bpy.data.cameras.new("cam")
    cam.lens = lens
    o = bpy.data.objects.new("cam", cam)
    bpy.context.scene.collection.objects.link(o)
    o.location = location
    o.rotation_euler = (Vector(target) - Vector(location)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = o


def sun(energy, color, direction):
    data = bpy.data.lights.new("sun", "SUN")
    data.energy, data.color = energy, color
    o = bpy.data.objects.new("sun", data)
    bpy.context.scene.collection.objects.link(o)
    o.rotation_euler = Vector(direction).to_track_quat("-Z", "Y").to_euler()


def sheet(path):
    """Render the exported models side by side for review."""
    clear()
    for name, at in (("player", (-4.3, 0, 0)), ("drone", (-1.8, 0, 0)), ("boss", (2.2, 0, 0)), ("asteroids", (-1.0, -3.2, 0))):
        before = set(bpy.context.scene.collection.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "models", "galaxy-%s.glb" % name))
        for o in set(bpy.context.scene.collection.objects) - before:
            if o.parent is None:
                o.location += Vector(at)
    world = bpy.data.worlds.new("w")
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.09, 0.1, 0.17, 1)
    sun(4.0, (1.0, 0.93, 0.84), (0.5, 0.4, -0.7))
    sun(2.0, (0.4, 0.6, 1.0), (-0.8, -0.3, -0.2))
    camera((0, -7.0, 10.5), (0, -1.0, 0), 45)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 32
    scene.cycles.use_denoising = False
    scene.render.resolution_x, scene.render.resolution_y = 1800, 1100
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["models", "backdrop"]
for arg in args:
    if arg.startswith("sheet="):
        sheet(os.path.abspath(arg[6:]))
    elif arg.startswith("only="):
        models(arg[5:])
    elif arg == "backdrop":
        paint_backdrop(os.path.join(ROOT, "galaxy", "space.jpg"))
    else:
        models()
