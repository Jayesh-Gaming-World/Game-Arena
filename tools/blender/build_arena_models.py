"""Arena lighting, scoreboard and crowd models for Mini Basketball.

Run: blender -b -P tools/blender/build_arena_models.py
Models are authored Z-up; the glTF export turns them Y-up. The front of every
model is Blender -Y, which becomes +Z in the game, so Object3D.lookAt aims it.
"""
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "models"))


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mat(name, color, rough, metal=0.0, emissive=None, strength=1.0):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emissive:
        b.inputs["Emission Color"].default_value = (*emissive, 1)
        b.inputs["Emission Strength"].default_value = strength
    return m


def obj_from_bm(name, bm, material, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    if smooth:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(38))
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


def lathe(name, profile, material, segs=40, sx=1.0, sz=1.0):
    """Spin (radius, forward) pairs around the front axis (Blender -Y)."""
    bm = bmesh.new()
    rings = []
    for r, f in profile:
        ring = []
        for i in range(segs):
            a = math.tau * i / segs
            ring.append(bm.verts.new((math.cos(a) * r * sx, -f, math.sin(a) * r * sz)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from_bm(name, bm, material)


def box(name, center, size, material, bevel=0.0, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES", profile=0.5)
    if rot is not None:
        bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return obj_from_bm(name, bm, material)


def rod(name, a, b, radius, material, segs=10):
    a, b = Vector(a), Vector(b)
    d = b - a
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=radius, radius2=radius, depth=d.length)
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    bmesh.ops.transform(bm, matrix=Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4(), verts=bm.verts)
    return obj_from_bm(name, bm, material)


def join(name, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    o.data.name = name
    return o


def export(filename):
    os.makedirs(OUT, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, filename), export_format="GLB", export_yup=True, export_apply=True)


def build_spotlight():
    clear()
    shell = mat("Housing", (0.018, 0.021, 0.028), 0.34, 0.75)
    trim = mat("Trim", (0.42, 0.44, 0.48), 0.28, 1.0)
    yoke = mat("Yoke", (0.05, 0.055, 0.065), 0.42, 0.8)
    reflector = mat("Reflector", (0.9, 0.82, 0.62), 0.2, 1.0, (1.0, 0.72, 0.36), 0.7)
    lens = mat("Lens", (1.0, 0.95, 0.82), 0.1, 0.0, (1.0, 0.92, 0.72), 3.0)

    # Head: pivot at the origin, lens forward.
    body = [(0.0, -0.36), (0.09, -0.355), (0.12, -0.34), (0.135, -0.29), (0.2, -0.265), (0.235, -0.23),
            (0.245, -0.14), (0.245, 0.06), (0.262, 0.075), (0.262, 0.11), (0.285, 0.13), (0.305, 0.19),
            (0.308, 0.235), (0.292, 0.252), (0.262, 0.25)]
    head = [lathe("body", body, shell)]
    for k in range(5):  # cooling fins
        f = -0.21 + k * 0.048
        head.append(lathe("fin", [(0.243, f), (0.29, f + 0.004), (0.292, f + 0.014), (0.243, f + 0.018)], shell))
    bright = [lathe("bezel", [(0.262, 0.25), (0.272, 0.268), (0.252, 0.276), (0.228, 0.262)], trim),
              lathe("band", [(0.247, 0.035), (0.256, 0.045), (0.247, 0.055)], trim),
              lathe("backband", [(0.138, -0.3), (0.148, -0.29), (0.138, -0.28)], trim)]
    lathe("Reflector", [(0.228, 0.262), (0.215, 0.225), (0.17, 0.17), (0.11, 0.14), (0.0, 0.132)], reflector)
    lathe("Lens", [(0.0, 0.232), (0.07, 0.228), (0.125, 0.212), (0.15, 0.196), (0.142, 0.185), (0.0, 0.19)], lens)
    lathe("LensRing", [(0.15, 0.196), (0.165, 0.206), (0.175, 0.19), (0.165, 0.172)], trim)
    # Four barn doors hinged on the bezel.
    for i, (dx, dz) in enumerate(((0, 1), (0, -1), (1, 0), (-1, 0))):
        length, width = 0.17, 0.36
        flare = math.radians(38)
        direction = Vector((dx * math.sin(flare), -math.cos(flare), dz * math.sin(flare)))
        side = Vector((-dz, 0, dx))
        base = Vector((dx * 0.292, -0.262, dz * 0.292))
        tip = base + direction * length
        bm = bmesh.new()
        normal = direction.cross(side).normalized() * 0.006
        pts = [base - side * width / 2, base + side * width / 2, tip + side * width * 0.36, tip - side * width * 0.36]
        front = [bm.verts.new(p + normal) for p in pts]
        back = [bm.verts.new(p - normal) for p in pts]
        bm.faces.new(front)
        bm.faces.new(list(reversed(back)))
        for a in range(4):
            b = (a + 1) % 4
            bm.faces.new((front[a], back[a], back[b], front[b]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        head.append(obj_from_bm("door", bm, shell, smooth=False))
        bright.append(rod("hinge", base - side * width * 0.48, base + side * width * 0.48, 0.011, trim, 8))
    for sx in (-1, 1):  # tilt knobs
        bright.append(rod("knob", (sx * 0.325, 0, 0), (sx * 0.4, 0, 0), 0.05, trim, 16))
        head.append(rod("axle", (sx * 0.23, 0, 0), (sx * 0.33, 0, 0), 0.03, shell, 12))
    join("HeadShell", head)
    join("HeadTrim", bright)

    # Mount: U shaped yoke, clamp and drop pipe. It only turns around the vertical.
    parts = []
    for sx in (-1, 1):
        parts.append(box("arm", (sx * 0.345, 0, 0.17), (0.035, 0.09, 0.4), yoke, 0.012))
        parts.append(rod("boss", (sx * 0.32, 0, 0), (sx * 0.37, 0, 0), 0.065, yoke, 20))
    parts.append(box("crown", (0, 0, 0.385), (0.73, 0.1, 0.045), yoke, 0.014))
    parts.append(rod("swivel", (0, 0, 0.4), (0, 0, 0.47), 0.075, yoke, 24))
    join("Yoke", parts)
    hang = [rod("pipe", (0, 0, 0.46), (0, 0, 0.62), 0.032, trim, 14),
            box("clamp", (0, 0, 0.645), (0.16, 0.14, 0.085), trim, 0.02),
            rod("clampbolt", (-0.12, 0, 0.645), (0.12, 0, 0.645), 0.014, trim, 8)]
    join("Clamp", hang)
    export("spotlight.glb")


def build_truss():
    clear()
    alu = mat("TrussAlu", (0.36, 0.38, 0.42), 0.34, 1.0)
    h, n, length = 0.17, 4, 2.0
    parts = []
    corners = [(-h, -h), (h, -h), (h, h), (-h, h)]
    for y, z in corners:
        parts.append(rod("chord", (-length / 2, y, z), (length / 2, y, z), 0.026, alu, 10))
    step = length / n
    for i in range(n):
        x0 = -length / 2 + i * step
        x1 = x0 + step
        for k in range(4):
            a, b = corners[k], corners[(k + 1) % 4]
            p, q = (a, b) if i % 2 == 0 else (b, a)
            parts.append(rod("diag", (x0, *p), (x1, *q), 0.011, alu, 6))
            parts.append(rod("post", (x0, *a), (x0, *b), 0.012, alu, 6))
    join("Truss", parts)
    export("truss.glb")


def build_scoreboard():
    clear()
    frame = mat("BoardFrame", (0.02, 0.024, 0.032), 0.3, 0.8)
    gold = mat("BoardGold", (0.82, 0.52, 0.14), 0.25, 1.0)
    lamp = mat("BoardLamp", (1.0, 0.8, 0.4), 0.2, 0.0, (1.0, 0.7, 0.25), 2.5)
    w, h = 6.0, 2.0
    body = [box("back", (0, 0.14, 0), (w + 0.36, 0.22, h + 0.36), frame, 0.07)]
    for z in (-h / 2 - 0.08, h / 2 + 0.08):
        body.append(box("bar", (0, 0, z), (w + 0.3, 0.14, 0.13), frame, 0.04))
    for x in (-w / 2 - 0.08, w / 2 + 0.08):
        body.append(box("post", (x, 0, 0), (0.13, 0.14, h + 0.3), frame, 0.04))
    join("BoardBody", body)
    trims = []
    for z in (-h / 2 - 0.005, h / 2 + 0.005):
        trims.append(box("tz", (0, -0.075, z), (w + 0.04, 0.03, 0.035), gold, 0.01))
    for x in (-w / 2 - 0.005, w / 2 + 0.005):
        trims.append(box("tx", (x, -0.075, 0), (0.035, 0.03, h + 0.04), gold, 0.01))
    for x in (-w / 2 - 0.08, w / 2 + 0.08):
        for z in (-h / 2 - 0.08, h / 2 + 0.08):
            trims.append(rod("bolt", (x, -0.05, z), (x, -0.11, z), 0.075, gold, 20))
    join("BoardTrim", trims)
    bulbs = [rod("bulb", (-w / 2 + 0.3 + i * (w - 0.6) / 14, -0.06, h / 2 + 0.2), (-w / 2 + 0.3 + i * (w - 0.6) / 14, -0.13, h / 2 + 0.2), 0.04, lamp, 10) for i in range(15)]
    join("BoardBulbs", bulbs)
    export("scoreboard.glb")


def build_spectator():
    """Seated fan. Origins sit on the pivots the crowd animation uses."""
    clear()
    white = mat("Cloth", (0.8, 0.8, 0.8), 0.75)

    def vertical(name, profile, sy=1.0, segs=12):
        bm = bmesh.new()
        rings = []
        for r, z in profile:
            rings.append([bm.verts.new((math.cos(math.tau * i / segs) * r, math.sin(math.tau * i / segs) * r * sy, z)) for i in range(segs)])
        for a, b in zip(rings, rings[1:]):
            for i in range(segs):
                j = (i + 1) % segs
                bm.faces.new((a[i], a[j], b[j], b[i]))
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        return obj_from_bm(name, bm, white)

    vertical("Torso", [(0.0, -0.22), (0.12, -0.215), (0.13, -0.12), (0.135, 0.02), (0.17, 0.12), (0.168, 0.17), (0.12, 0.215), (0.052, 0.235), (0.045, 0.27), (0.0, 0.275)], 0.68)
    vertical("Head", [(0.0, -0.12), (0.055, -0.108), (0.092, -0.068), (0.108, -0.005), (0.106, 0.045), (0.085, 0.095), (0.048, 0.122), (0.0, 0.132)], 0.96)
    hair = vertical("Hair", [(0.114, 0.012), (0.116, 0.05), (0.094, 0.104), (0.052, 0.135), (0.0, 0.145)], 1.0)
    hair.location = (0, 0.012, 0)
    vertical("Arm", [(0.0, -0.19), (0.03, -0.182), (0.038, -0.15), (0.034, -0.11), (0.045, -0.02), (0.056, 0.11), (0.046, 0.158), (0.0, 0.17)], 1.0, 8)
    export("spectator.glb")


build_spotlight()
build_truss()
build_scoreboard()
build_spectator()
print("ARENA_DONE")
