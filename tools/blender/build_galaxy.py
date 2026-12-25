"""Galaxy Blitz art: ships, mothership, asteroids and the deep space backdrop.

Run: blender -b -P tools/blender/build_galaxy.py -- [models] [backdrop] [sheet=out.png]
Ships are authored with Z up. The player's nose points +Y (away from the camera in game),
enemy noses point -Y (towards the player).
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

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


def join_by_material(label):
    """One mesh per material keeps the draw call count low."""
    groups = {}
    for o in list(bpy.context.scene.collection.objects):
        groups.setdefault(o.data.materials[0].name, []).append(o)
    for name, objects in groups.items():
        bpy.ops.object.select_all(action="DESELECT")
        for o in objects:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        if len(objects) > 1:
            bpy.ops.object.join()
        bpy.context.view_layer.objects.active.name = label + "_" + name


def export(filename):
    path = os.path.join(ROOT, "models", filename)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True)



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
        # Wings: layered armor plates separated by dark panel gaps, cobalt squadron band, leading-edge trim.
        droop = lambda xx: 0.07 * abs(xx) - 0.01
        for (cx, cy, sx, sy, ang) in ((0.42, -0.2, 0.2, 0.3, 0.55), (0.66, -0.36, 0.2, 0.26, 0.62), (0.86, -0.58, 0.16, 0.16, 0.2)):
            box("wing_gap", (side * cx, cy, 0.03 + droop(cx)), (sx + 0.03, sy + 0.03, 0.006), panel, 0.002, rot=(0, 0, -side * ang))
            box("wing_plate", (side * cx, cy, 0.036 + droop(cx)), (sx, sy, 0.012), armor, 0.004, rot=(0, 0, -side * ang))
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


def asteroid(seed):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=1.0)
    random.seed(seed)
    offset = Vector((seed * 3.1, seed * 1.7, seed * 5.3))
    craters = [(Vector((random.gauss(0, 1), random.gauss(0, 1), random.gauss(0, 1))).normalized(), random.uniform(0.2, 0.5)) for _ in range(11)]
    shade = []
    for v in bm.verts:
        n = v.co.normalized()
        height = 1.0 + 0.36 * noise.fractal(n * 1.25 + offset, 0.9, 2.0, 3) + 0.11 * noise.fractal(n * 4.0 + offset, 0.8, 2.2, 2)
        pit = 0.0
        for center, size in craters:
            d = (n - center).length / size
            if d < 1.0:
                pit -= size * 0.2 * (1 - d * d)
            elif d < 1.35:
                pit += size * 0.045 * (1 - abs(d - 1.17) / 0.18)
        v.co = n * (height + pit)
        tone = 0.5 + 0.5 * noise.fractal(n * 3.2 + offset, 0.8, 2.0, 4)
        shade.append(max(0.0, min(1.0, tone + pit * 2.4 + (height - 1.0) * 0.6)))
    warm = Vector((0.40, 0.29, 0.20))
    cold = Vector((0.03, 0.026, 0.034))
    layer = bm.loops.layers.float_color.new("Col")
    bm.verts.index_update()
    for face in bm.faces:
        for loop in face.loops:
            c = cold.lerp(warm, shade[loop.vert.index] ** 1.4)
            loop[layer] = (c.x, c.y, c.z, 1)
    # Flat shaded facets read as chipped, craggy cliff faces under the rim lights.
    for f in bm.faces:
        f.smooth = False
    o = obj("Asteroid%d" % seed, bm, rock_mat(), smooth=False)
    o.location = ((seed - 2) * 3.0, 0, 0)
    return o


def rock_mat():
    m = bpy.data.materials.get("Rock")
    if m:
        return m
    m = mat("Rock", (1, 1, 1), 0.88, 0.08)
    node = m.node_tree.nodes.new("ShaderNodeVertexColor")
    node.layer_name = "Col"
    m.node_tree.links.new(node.outputs["Color"], m.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    return m


def models():
    for label, build, detail in (("Player", player, player_detail), ("Drone", drone, drone_detail), ("Boss", mothership, boss_detail)):
        clear()
        build()
        detail()
        join_by_material(label)
        export("galaxy-%s.glb" % label.lower())
    clear()
    for seed in (1, 2, 3):
        asteroid(seed)
    export("galaxy-asteroids.glb")


# ---------------------------------------------------------------- renders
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


def render(path, width, height, samples):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "JPEG" if path.endswith(".jpg") else "PNG"
    scene.render.image_settings.quality = 90
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print("RENDERED", os.path.basename(path))


def sheet(path):
    clear()
    for label, build, at in (("p", player, (-4.6, 0, 0)), ("d", drone, (-1.7, 0, 0)), ("b", mothership, (2.6, 0, 0))):
        before = set(bpy.context.scene.collection.objects)
        build()
        for o in set(bpy.context.scene.collection.objects) - before:
            o.location += Vector(at)
    for seed in (1, 2, 3):
        o = asteroid(seed)
        o.location = (-3.4 + (seed - 1) * 3.2, -3.2, 0)
    world = bpy.data.worlds.new("w")
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.03, 0.035, 0.08, 1)
    sun(3.5, (1.0, 0.95, 0.88), (-0.5, 0.4, -0.7))
    sun(2.0, (0.4, 0.6, 1.0), (0.8, -0.3, -0.2))
    camera((0, -9.5, 10), (0, -1.0, 0), 45)
    render(path, 1500, 900, 48)


def backdrop():
    clear()
    scene = bpy.context.scene
    world = bpy.data.worlds.new("space")
    scene.world = world
    world.use_nodes = True
    t = world.node_tree
    link = t.links.new
    coord = t.nodes.new("ShaderNodeTexCoord")

    def cloud(scale, detail, distortion, offset, low, high, color):
        mapping = t.nodes.new("ShaderNodeMapping")
        mapping.inputs["Location"].default_value = offset
        link(coord.outputs["Generated"], mapping.inputs["Vector"])
        tex = t.nodes.new("ShaderNodeTexNoise")
        tex.inputs["Scale"].default_value = scale
        tex.inputs["Detail"].default_value = detail
        tex.inputs["Roughness"].default_value = 0.62
        tex.inputs["Distortion"].default_value = distortion
        link(mapping.outputs["Vector"], tex.inputs["Vector"])
        ramp = t.nodes.new("ShaderNodeMapRange")
        ramp.interpolation_type = "SMOOTHSTEP"
        ramp.inputs["From Min"].default_value, ramp.inputs["From Max"].default_value = low, high
        link(tex.outputs["Fac"], ramp.inputs["Value"])
        tint = t.nodes.new("ShaderNodeMix")
        tint.data_type = "RGBA"
        tint.inputs["A"].default_value = (0, 0, 0, 1)
        tint.inputs["B"].default_value = (*color, 1)
        link(ramp.outputs["Result"], tint.inputs["Factor"])
        return tint.outputs["Result"]

    def add(a, b, kind="ADD"):
        node = t.nodes.new("ShaderNodeMix")
        node.data_type, node.blend_type = "RGBA", kind
        node.inputs["Factor"].default_value = 1.0
        link(a, node.inputs["A"])
        link(b, node.inputs["B"])
        return node.outputs["Result"]

    base = t.nodes.new("ShaderNodeRGB")
    base.outputs[0].default_value = (0.0022, 0.0028, 0.012, 1)
    color = add(base.outputs[0], cloud(2.1, 9, 0.9, (1.3, 0.2, 2.2), 0.47, 0.78, (0.07, 0.012, 0.15)))
    color = add(color, cloud(2.9, 10, 1.3, (4.0, 1.0, 0.4), 0.52, 0.8, (0.004, 0.075, 0.13)))
    color = add(color, cloud(4.4, 10, 0.6, (0.4, 3.0, 1.0), 0.6, 0.84, (0.17, 0.028, 0.07)))
    dust = cloud(5.5, 8, 1.0, (7.0, 2.0, 1.0), 0.5, 0.7, (0.75, 0.75, 0.75))
    invert = t.nodes.new("ShaderNodeInvert")
    link(dust, invert.inputs["Color"])
    color = add(color, invert.outputs["Color"], "MULTIPLY")
    link(color, t.nodes["Background"].inputs["Color"])

    # Stars: tiny emissive points scattered over the far field.
    camera((0, 0, 0), (0, 1, 0), 32)
    stars = [mat("s%d" % i, (0, 0, 0), 1, emit=c, power=p) for i, (c, p) in enumerate((((0.75, 0.82, 1.0), 1.6), ((1.0, 0.86, 0.66), 1.2), ((0.65, 0.75, 1.0), 0.55)))]
    unit = []
    for material in stars:
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1.0)
        o = obj("starbase", bm, material)
        unit.append(o.data)
        bpy.data.objects.remove(o)
    random.seed(4)
    for _ in range(2600):
        x, z = random.uniform(-0.62, 0.62), random.uniform(-0.42, 0.42)
        o = bpy.data.objects.new("star", random.choice(unit))
        bpy.context.scene.collection.objects.link(o)
        o.location = (x * 200, 200 / 1.125 * 1.0, z * 200)
        o.scale = (random.uniform(0.05, 0.13) * (2.6 if random.random() < 0.018 else 1),) * 3

    # A banded gas giant with a ring, low in the left corner, and a small moon.
    def planet_mat():
        m = mat("planet", (0.1, 0.2, 0.4), 0.85)
        n = m.node_tree
        tc, mp, tex, ramp = (n.nodes.new(k) for k in ("ShaderNodeTexCoord", "ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeValToRGB"))
        mp.inputs["Scale"].default_value = (0.022, 0.022, 0.2)
        tex.inputs["Scale"].default_value, tex.inputs["Detail"].default_value, tex.inputs["Distortion"].default_value = 1.5, 5, 0.9
        n.links.new(tc.outputs["Object"], mp.inputs["Vector"])
        n.links.new(mp.outputs["Vector"], tex.inputs["Vector"])
        n.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
        els = ramp.color_ramp.elements
        els[0].position, els[0].color = 0.32, (0.012, 0.022, 0.09, 1)
        els[1].position, els[1].color = 0.72, (0.5, 0.35, 0.3, 1)
        for pos, c in ((0.45, (0.03, 0.12, 0.3, 1)), (0.54, (0.14, 0.3, 0.46, 1)), (0.61, (0.06, 0.07, 0.22, 1))):
            els.new(pos).color = c
        n.links.new(ramp.outputs["Color"], n.nodes["Principled BSDF"].inputs["Base Color"])
        return m

    def sphere(center, radius, material):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=7, radius=radius)
        o = obj("body", bm, material, angle=80)
        o.location = center
        return o

    center = Vector((-27, 60, -18.5))
    world_body = sphere(center, 13.5, planet_mat())
    world_body.rotation_euler = (math.radians(8), math.radians(-24), 0)

    # Atmosphere: a slightly larger shell that glows only where it is seen edge on.
    air = bpy.data.materials.new("air")
    air.use_nodes = True
    n = air.node_tree
    n.nodes.remove(n.nodes["Principled BSDF"])
    weight, power, emission, clear_node, mix = (n.nodes.new(k) for k in ("ShaderNodeLayerWeight", "ShaderNodeMath", "ShaderNodeEmission", "ShaderNodeBsdfTransparent", "ShaderNodeMixShader"))
    weight.inputs["Blend"].default_value = 0.5
    power.operation = "POWER"
    power.inputs[1].default_value = 3.0
    emission.inputs["Color"].default_value = (0.1, 0.45, 1.0, 1)
    emission.inputs["Strength"].default_value = 0.8
    n.links.new(weight.outputs["Facing"], power.inputs[0])
    n.links.new(power.outputs[0], mix.inputs["Fac"])
    n.links.new(clear_node.outputs[0], mix.inputs[1])
    n.links.new(emission.outputs[0], mix.inputs[2])
    n.links.new(mix.outputs[0], n.nodes["Material Output"].inputs["Surface"])
    sphere(center, 13.85, air)

    for k, (radius, width, tone) in enumerate(((17.6, 0.9, 0.3), (19.3, 0.5, 0.18), (20.6, 0.25, 0.4))):
        ring = torus("ring%d" % k, (0, 0, 0), radius, width, mat("ring%d" % k, (tone, tone * 0.85, tone * 0.8), 0.9), axis="Z", segs=260, sides=12)
        ring.scale = (1, 1, 0.012 / width)
        ring.location = center
        ring.rotation_euler = (math.radians(16), math.radians(-24), 0)

    moon = mat("moonrock", (0.26, 0.22, 0.24), 0.95)
    sphere(Vector((24, 68, 13)), 2.7, moon)
    sun(3.6, (1.0, 0.9, 0.82), (-0.9, -0.05, -0.42))
    render(os.path.join(ROOT, "galaxy", "space.jpg"), 1920, 1200, 64)


args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["models", "backdrop"]
for arg in args:
    if arg.startswith("sheet="):
        sheet(os.path.abspath(arg[6:]))
    else:
        {"models": models, "backdrop": backdrop}[arg]()
