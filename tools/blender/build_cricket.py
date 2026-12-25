"""Cricket Smash art: textured willow bat, leather ball, LED stumps and bails, players, rope and floodlights.

Run: python3 tools/blender/cricket_textures.py && blender -b -P tools/blender/build_cricket.py [-- preview=/tmp/cricket]
Models are authored in metres-like game units with Z up; the glTF export turns Z up into Y up,
so a part that faces -Y here faces +Z in the game.
The bat hangs down -Z from its grip so it drops straight into the batter's hands.
The wicket keeps its bails under a separate "Bails" empty so the game can knock them flying.
Player parts are separate named nodes whose materials the game recolours per team.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..", "client", "assets", "models")
SRC = os.path.join(HERE, "cricket-src")
TAU = math.tau

def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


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
    if "Coat Weight" in b.inputs:
        b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    return m


def link(name, mesh, parent=None):
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    if parent:
        o.parent = parent
    return o


def empty(name, parent=None):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    if parent:
        o.parent = parent
    return o


def finish(name, bm, mats, parent=None, smooth=True, angle=32):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        mesh.materials.append(bpy.data.materials[m])
    if smooth:
        mesh.shade_smooth()
        try:
            mesh.set_sharp_from_angle(angle=math.radians(angle))
        except Exception:
            pass
    return link(name, mesh, parent)


def image(name, data=False):
    img = bpy.data.images.load(os.path.join(SRC, name), check_existing=True)
    if data:
        img.colorspace_settings.name = "Non-Color"
    return img


def tmat(name, color=None, normal=None, rough_map=None, rough=0.45, metal=0.0, coat=0.0, strength=1.0,
         tint=(1, 1, 1)):
    """Principled material with packed PBR maps that the glTF exporter understands."""
    m = mat(name, tint, rough, metal, coat=coat)
    nodes, links = m.node_tree.nodes, m.node_tree.links
    bsdf = nodes["Principled BSDF"]

    def tex(img):
        node = nodes.new("ShaderNodeTexImage")
        node.image = img
        return node

    if color:
        links.new(tex(image(color)).outputs["Color"], bsdf.inputs["Base Color"])
    if rough_map:
        split = nodes.new("ShaderNodeSeparateColor")
        links.new(tex(image(rough_map, True)).outputs["Color"], split.inputs["Color"])
        links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    if normal:
        nm = nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = strength
        links.new(tex(image(normal, True)).outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return m


def loft(name, rings, mats, parent=None, caps=True, face_mat=None, smooth=True, angle=32, uv=None):
    """rings: list of closed loops of equal length. uv(ring, index, point) -> (u, v), index may equal n."""
    bm = bmesh.new()
    layer = bm.loops.layers.uv.new("UVMap") if uv else None
    vr = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(rings[0])
    for k in range(len(rings) - 1):
        a, b = vr[k], vr[k + 1]
        for i in range(n):
            f = bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
            if face_mat:
                f.material_index = face_mat(k, i)
            if uv:
                corners = ((k, i), (k, i + 1), (k + 1, i + 1), (k + 1, i))
                for loop, (r, j) in zip(f.loops, corners):
                    loop[layer].uv = uv(r, j, rings[r][j % n])
    if caps:
        for k, verts in ((0, list(reversed(vr[0]))), (len(rings) - 1, vr[-1])):
            f = bm.faces.new(verts)
            if face_mat:
                f.material_index = face_mat(min(k, len(rings) - 2), 0)
            if uv:
                for loop in f.loops:
                    loop[layer].uv = uv(k, 0, tuple(loop.vert.co))
    return finish(name, bm, mats, parent, smooth, angle)


def ellipse(z, rx, ry, n=24, cx=0.0, cy=0.0, square=1.0):
    """Super-ellipse loop at height z. square < 1 flattens the sides."""
    pts = []
    for i in range(n):
        a = TAU * i / n
        c, s = math.cos(a), math.sin(a)
        pts.append((cx + rx * math.copysign(abs(c) ** square, c), cy + ry * math.copysign(abs(s) ** square, s), z))
    return pts


def tube(name, sections, material, parent=None, n=24, caps=True, uv_scale=(2, 4), square=1.0):
    """sections: (z, rx, ry[, cx, cy]) from one end to the other."""
    rings = []
    for s in sections:
        z, rx, ry = s[:3]
        cx, cy = (s[3], s[4]) if len(s) > 3 else (0.0, 0.0)
        rings.append(ellipse(z, rx, ry, n, cx, cy, square))
    return loft(name, rings, material if isinstance(material, list) else [material], parent, caps,
                angle=55, uv=lambda r, i, p: (i / n * uv_scale[0], p[2] * uv_scale[1]))


def blob(name, center, scale, material, parent=None, segments=24, rings=16, shape=None):
    """Ellipsoid, optionally reshaped by shape(unit_vector) -> Vector."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=1.0, calc_uvs=True)
    for v in bm.verts:
        p = shape(v.co.copy()) if shape else v.co
        v.co = Vector((center[0] + p.x * scale[0], center[1] + p.y * scale[1], center[2] + p.z * scale[2]))
    return finish(name, bm, [material], parent, angle=60)


def rod(name, points, radius, material, parent=None, n=8):
    """A swept round bar through the points."""
    pts = [Vector(p) for p in points]
    rings = []
    for k, p in enumerate(pts):
        d = (pts[min(k + 1, len(pts) - 1)] - pts[max(k - 1, 0)]).normalized()
        q = d.to_track_quat("Z", "Y")
        rings.append([tuple(p + q @ Vector((radius * math.cos(TAU * i / n), radius * math.sin(TAU * i / n), 0)))
                      for i in range(n)])
    return loft(name, rings, [material], parent, angle=70)


def box(name, center, size, material, parent=None, bevel=0.004, segments=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((center[0] + v.co.x * size[0], center[1] + v.co.y * size[1], center[2] + v.co.z * size[2]))
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=segments, affect="EDGES")
    return finish(name, bm, [material], parent, angle=50)


# ------------------------------------------------------------------ bat

BAT_KEYS = [
    # z, width, thickness, spine height (toe to shoulder)
    (-0.950, 0.124, 0.030, 0.010),
    (-0.940, 0.146, 0.042, 0.016),
    (-0.920, 0.160, 0.050, 0.024),
    (-0.860, 0.165, 0.054, 0.038),
    (-0.760, 0.166, 0.056, 0.044),
    (-0.640, 0.164, 0.054, 0.041),
    (-0.540, 0.156, 0.047, 0.030),
    (-0.470, 0.134, 0.040, 0.022),
    (-0.420, 0.094, 0.034, 0.014),
    (-0.392, 0.052, 0.030, 0.008),
]


def bat_sample(z):
    ks = BAT_KEYS
    if z <= ks[0][0]:
        return ks[0][1:]
    for a, b in zip(ks, ks[1:]):
        if a[0] <= z <= b[0]:
            t = (z - a[0]) / (b[0] - a[0])
            t = t * t * (3 - 2 * t)
            return tuple(a[i] + (b[i] - a[i]) * t for i in range(1, 4))
    return ks[-1][1:]


def face_y(x, z):
    w, thick, _ = bat_sample(z)
    return -thick * 0.30 - 0.005 * max(0.0, 1 - (x / (w / 2)) ** 2)


def back_y(x, z):
    w, thick, spine = bat_sample(z)
    t = min(1.0, abs(x) / (w / 2))
    return -thick * 0.30 + thick * 0.40 + spine * (1 - t) ** 1.25 + thick * 0.10 * math.sin(math.pi * t)


def blade_section(z):
    """Crowned hitting face at -Y, rounded edges and a tall V spine on the back."""
    w = bat_sample(z)[0]
    hw, thick = w / 2, bat_sample(z)[1]
    pts = []
    for i in range(17):
        x = -hw + 0.004 + (w - 0.008) * i / 16
        pts.append((x, face_y(x, z), z))
    edge0, edge1 = -thick * 0.30, -thick * 0.30 + thick * 0.40
    for k in (1, 2, 3):
        a = -math.pi / 2 + math.pi * k / 4
        pts.append((hw - 0.004 + 0.0065 * math.cos(a), (edge0 + edge1) / 2 + (edge1 - edge0) / 2 * math.sin(a), z))
    for i in range(25):
        x = hw - 0.004 - (w - 0.008) * i / 24
        pts.append((x, back_y(x, z), z))
    for k in (1, 2, 3):
        a = math.pi / 2 + math.pi * k / 4
        pts.append((-hw + 0.004 + 0.0065 * math.cos(a), (edge0 + edge1) / 2 + (edge1 - edge0) / 2 * math.sin(a), z))
    return pts


def wrap_label(name, z0, z1, half, material, root, surface, side, uv, lift=0.0008):
    """A decal that follows the blade surface."""
    bm = bmesh.new()
    layer = bm.loops.layers.uv.new("UVMap")
    nx, nz = 16, 14
    grid = []
    for k in range(nz + 1):
        z = z0 + (z1 - z0) * k / nz
        width = min(half, bat_sample(z)[0] / 2 - 0.007)
        row = []
        for i in range(nx + 1):
            s = i / nx
            x = -width + 2 * width * s
            row.append((bm.verts.new((x, surface(x, z) + side * lift, z)), uv(s, k / nz)))
        grid.append(row)
    for a, b in zip(grid, grid[1:]):
        for i in range(nx):
            corners = [a[i], a[i + 1], b[i + 1], b[i]]
            if side > 0:
                corners.reverse()
            f = bm.faces.new([c[0] for c in corners])
            for loop, c in zip(f.loops, corners):
                loop[layer].uv = c[1]
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(bpy.data.materials[material])
    mesh.shade_smooth()
    return link(name, mesh, root)


def build_bat():
    tmat("Willow", "willow.jpg", "willow_n.png", "willow_r.png", coat=0.35, strength=0.8)
    mat("Cane", (0.55, 0.36, 0.16), 0.5)
    tmat("Grip", "grip.jpg", "grip_n.png", rough=0.7, strength=1.2)
    mat("GripBand", (0.72, 0.03, 0.05), 0.4, coat=0.4)
    tmat("Sticker", "sticker.jpg", rough=0.28, coat=0.6)
    tmat("ToeSticker", "toe.jpg", rough=0.3, coat=0.5)
    mat("ToeGuard", (0.03, 0.03, 0.035), 0.6)
    mat("Collar", (0.85, 0.86, 0.9), 0.25, metal=0.8)
    root = empty("Bat")
    zs = [-0.950, -0.946, -0.940, -0.930]
    z = -0.918
    while z < -0.395:
        zs.append(z)
        z += 0.014
    zs.append(-0.392)
    rings = [blade_section(z) for z in zs]
    loft("Blade", rings, ["Willow"], root, angle=42,
         uv=lambda r, i, p: (0.5 + (p[0] + (p[1] * 0.6 if abs(p[0]) > 0.07 else 0)) / 0.19, (p[2] + 0.96) / 0.58))

    rings = []
    for z, s in ((-0.956, 0.93), (-0.951, 1.0), (-0.940, 1.0), (-0.935, 0.985)):
        rings.append([(x * s * 1.015, y * s * 1.05, z) for x, y, _ in blade_section(max(z, -0.950))])
    loft("ToeGuard", rings, ["ToeGuard"], root)

    # Labels read bottom to top on both sides of the blade.
    wrap_label("LabelFace", -0.720, -0.430, 0.062, "Sticker", root, face_y, -1, lambda s, t: (t, 1 - s))
    wrap_label("LabelBack", -0.700, -0.430, 0.058, "Sticker", root, back_y, 1, lambda s, t: (t, s), 0.0014)
    wrap_label("ToeFace", -0.910, -0.835, 0.070, "ToeSticker", root, face_y, -1, lambda s, t: (s, t))
    wrap_label("ToeBack", -0.910, -0.835, 0.070, "ToeSticker", root, back_y, 1, lambda s, t: (1 - s, t), 0.0014)

    tube("Handle", [(z, 0.0175, 0.0158) for z in (-0.44, -0.36, -0.2, -0.02, 0.012)], "Cane", root)
    tube("GripSleeve", [(-0.350, 0.0215, 0.0198), (-0.338, 0.0232, 0.0214), (0.000, 0.0232, 0.0214), (0.006, 0.022, 0.020)],
         "Grip", root, n=32, uv_scale=(2, 7))
    tube("GripKnob", [(z, 0.0232 * s, 0.0214 * s) for z, s in ((0.004, 1.0), (0.012, 1.14), (0.024, 1.16), (0.032, 0.9), (0.035, 0.4))],
         "GripBand", root)
    tube("TwineLow", [(-0.366, 0.0228, 0.0208), (-0.362, 0.0238, 0.022), (-0.346, 0.0238, 0.022), (-0.342, 0.0232, 0.0214)], "GripBand", root)
    for k in range(5):
        z = -0.388 + k * 0.0042
        tube("Twine%d" % k, [(z, 0.0205, 0.0188), (z + 0.002, 0.0222, 0.0202), (z + 0.004, 0.0205, 0.0188)], "Collar", root, caps=False)
    tube("Splice", [(-0.430, 0.026, 0.018), (-0.405, 0.025, 0.019), (-0.385, 0.020, 0.018)], "Cane", root)
    return root


# ------------------------------------------------------------------ ball

def build_ball():
    tmat("Leather", "ball.jpg", "ball_n.png", "ball_r.png", coat=0.9, strength=1.0)
    R = 0.084
    root = empty("Ball")
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=72, v_segments=56, radius=R, calc_uvs=True)
    for v in bm.verts:
        lat = math.degrees(math.asin(max(-1, min(1, v.co.z / R))))
        lift = 0.0042 * math.exp(-(lat / 3.0) ** 2)
        for off in (4.2, 9.4):
            lift += 0.0007 * math.exp(-((abs(lat) - off) / 1.4) ** 2)
        v.co *= 1 + lift / R
    finish("LeatherBall", bm, ["Leather"], root, angle=80)
    return root


# ------------------------------------------------------------------ stumps and bails

def build_wicket():
    tmat("Ash", "willow.jpg", "willow_n.png", rough=0.26, coat=0.7, strength=0.35)
    tmat("Band", "band.jpg", rough=0.3, coat=0.6)
    mat("StumpLED", (0.02, 0.85, 0.5), 0.08, emit=(0.1, 0.95, 0.6), power=2.2, coat=1.0)
    mat("BailLED", (1.0, 0.2, 0.02), 0.1, emit=(1.0, 0.2, 0.03), power=3.0, coat=1.0)
    mat("BailMetal", (0.85, 0.86, 0.9), 0.16, metal=1.0)
    mat("Ferrule", (0.55, 0.57, 0.62), 0.25, metal=1.0)
    mat("Base", (0.03, 0.035, 0.05), 0.5, metal=0.3)
    root = empty("Wicket")
    for idx, x in enumerate((-0.105, 0.0, 0.105)):
        sections = [(z, r, r, x, 0.0) for z, r in (
            (0.000, 0.0125), (0.006, 0.0195), (0.020, 0.0212), (0.40, 0.0212), (0.70, 0.0212),
            (0.735, 0.019), (0.750, 0.015), (0.757, 0.009))]
        tube("Stump%d" % idx, sections, "Ash", root, n=32, uv_scale=(1, 1.3))
        band = [ellipse(z, r, r, 32, x, 0.0) for z, r in ((0.475, 0.0212), (0.478, 0.0221), (0.592, 0.0221), (0.595, 0.0212))]
        loft("Band%d" % idx, band, ["Band"], root, caps=False, angle=60,
             uv=lambda r, i, p: (i / 32 + 0.5, (p[2] - 0.475) / 0.12))
        for z0, z1 in ((0.022, 0.050), (0.668, 0.682), (0.692, 0.697), (0.720, 0.734)):
            tube("Ferrule%d" % idx, [(z0, 0.0214, 0.0214, x, 0), (z0 + 0.002, 0.0224, 0.0224, x, 0),
                                     (z1 - 0.002, 0.0224, 0.0224, x, 0), (z1, 0.0214, 0.0214, x, 0)], "Ferrule", root, caps=False)
        # translucent light pipes, front and back
        for side in (-1, 1):
            rod("Pipe%d" % idx, [(x, side * 0.0196, z) for z in (0.062, 0.07, 0.2, 0.35, 0.462)], 0.0070, "StumpLED", root)
            rod("PipeTop%d" % idx, [(x, side * 0.0196, z) for z in (0.605, 0.615, 0.65, 0.66)], 0.0070, "StumpLED", root)
        tube("Foot%d" % idx, [(0.0, 0.031, 0.031, x, 0), (0.008, 0.030, 0.030, x, 0), (0.016, 0.022, 0.022, x, 0)], "Base", root)
    bails = empty("Bails", root)
    for bi, cx in enumerate((-0.0525, 0.0525)):
        def turned(name, profile, material):
            rings = [[(cx + u, r * math.cos(TAU * i / 24), 0.7725 + r * math.sin(TAU * i / 24)) for i in range(24)]
                     for u, r in profile]
            loft(name, rings, [material], bails, angle=45)
        turned("Spigot%d" % bi, [(-0.056, 0.004), (-0.052, 0.0078), (-0.036, 0.0078), (-0.034, 0.006)], "BailMetal")
        turned("Spigot%db" % bi, [(0.034, 0.006), (0.036, 0.0078), (0.052, 0.0078), (0.056, 0.004)], "BailMetal")
        turned("Barrel%d" % bi, [(-0.035, 0.009), (-0.028, 0.0148), (-0.012, 0.0155), (0.012, 0.0155), (0.028, 0.0148), (0.035, 0.009)], "BailLED")
        for u in (-0.031, 0.0, 0.031):
            turned("BailRing%d" % bi, [(u - 0.0035, 0.0125), (u - 0.0025, 0.0166), (u + 0.0025, 0.0166), (u + 0.0035, 0.0125)], "BailMetal")
    return root


# ------------------------------------------------------------------ players

def player_materials():
    tmat("Kit", "fabric.jpg", "fabric_n.png", rough=0.66, strength=0.7)
    tmat("Trim", "fabric.jpg", "fabric_n.png", rough=0.55, strength=0.7)
    mat("Skin", (0.34, 0.13, 0.055), 0.55)
    mat("Hair", (0.012, 0.008, 0.006), 0.6)
    mat("Eye", (0.02, 0.012, 0.01), 0.2)
    mat("Lip", (0.22, 0.055, 0.035), 0.45)
    mat("Navy", (0.008, 0.018, 0.07), 0.3, coat=0.7)
    tmat("White", "fabric.jpg", "fabric_n.png", rough=0.5, strength=0.5)
    tmat("Pants", "fabric.jpg", "fabric_n.png", rough=0.68, strength=0.7)
    mat("Sole", (0.04, 0.045, 0.06), 0.65)
    mat("Grille", (0.55, 0.58, 0.65), 0.22, metal=1.0)


def part(name):
    return empty(name)


def stripe_mat(n, width):
    """Material 1 on a narrow band down each side of a loft."""
    def pick(k, i):
        a = (i + 0.5) / n * 360
        return 1 if min(abs(a), abs(a - 180), abs(a - 360)) < width else 0
    return pick


def build_torso():
    root = part("Torso")
    n = 40
    sections = [(0.765, 0.150, 0.092), (0.82, 0.196, 0.122), (0.86, 0.190, 0.128), (0.90, 0.178, 0.125), (0.97, 0.162, 0.112),
                (1.06, 0.175, 0.118), (1.18, 0.208, 0.135), (1.30, 0.238, 0.150), (1.40, 0.250, 0.148),
                (1.47, 0.252, 0.134), (1.515, 0.220, 0.116), (1.545, 0.150, 0.098), (1.565, 0.078, 0.078)]
    rings = [ellipse(z, rx, ry, n, square=0.86) for z, rx, ry in sections]
    side = stripe_mat(n, 12)
    shirt = loft("Shirt", rings, ["Kit", "Trim", "Pants"], root, angle=60,
                 face_mat=lambda k, i: 2 if k < 3 else (1 if (k == len(sections) - 4 and (i % 20) in (0, 1, 18, 19)) else side(k, i)),
                 uv=lambda r, i, p: (i / n * 3, p[2] * 3))
    tube("Belt", [(0.868, 0.184, 0.131), (0.872, 0.188, 0.134), (0.906, 0.183, 0.130), (0.910, 0.176, 0.124)], "Navy", root, n=40, caps=False, square=0.86)
    box("Buckle", (0, -0.133, 0.89), (0.05, 0.012, 0.032), "Grille", root)
    tube("Collar", [(1.545, 0.088, 0.085), (1.566, 0.082, 0.080), (1.578, 0.066, 0.066)], "Trim", root, caps=False)
    tube("Neck", [(1.53, 0.062, 0.064), (1.60, 0.056, 0.058), (1.66, 0.058, 0.060)], "Skin", root)
    for sx in (-1, 1):
        blob("Shoulder", (sx * 0.212, 0, 1.438), (0.070, 0.084, 0.072), "Kit", root)
        rod("Seam", [(sx * 0.07, -0.074, 1.555), (sx * 0.16, -0.098, 1.535), (sx * 0.242, -0.070, 1.49)], 0.0075, "Trim", root)
    # squad number on the back and a crest on the chest, wrapped onto the shirt
    for name, body_text, size, z, face, material in (("Number", "18", 0.21, 1.25, 1, "Trim"), ("Front", "ARENA", 0.056, 1.29, -1, "Trim")):
        curve = bpy.data.curves.new(name, "FONT")
        curve.body = body_text
        curve.size = size
        curve.align_x = "CENTER"
        curve.align_y = "CENTER"
        curve.font = bpy.data.fonts.load("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", check_existing=True)
        text = bpy.data.objects.new(name, curve)
        bpy.context.scene.collection.objects.link(text)
        mesh = bpy.data.meshes.new_from_object(text.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(text)
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=2, use_grid_fill=True)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        uv = bm.loops.layers.uv.new("UVMap")
        for v in bm.verts:
            x, h = v.co.x, v.co.y
            zz = z + h
            # nearest shirt radius at this height
            for a, b in zip(sections, sections[1:]):
                if a[0] <= zz <= b[0]:
                    t = (zz - a[0]) / (b[0] - a[0])
                    rx, ry = a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t
                    break
            else:
                rx, ry = 0.2, 0.13
            c = max(-1, min(1, x / rx))
            cs = abs(c) ** (1 / 0.86)
            depth = ry * max(0.0, 1 - cs * cs) ** 0.43
            v.co = Vector((-x * face, face * (depth + 0.006), zz))
        bm.normal_update()
        for f in bm.faces:
            if f.normal.y * face < 0:
                f.normal_flip()
        mesh2 = bpy.data.meshes.new(name + "Mesh")
        bm.to_mesh(mesh2)
        bm.free()
        mesh2.materials.append(bpy.data.materials[material])
        link(name, mesh2, root)
    return root


def build_head():
    root = part("Head")

    def jaw(p):
        k = max(0.0, -p.z - 0.15)
        p.x *= 1 - 0.34 * k
        p.y *= 1 - 0.10 * k
        return p

    blob("Skull", (0, 0, 0), (0.108, 0.120, 0.148), "Skin", root, 32, 24, jaw)
    blob("Nose", (0, -0.120, -0.012), (0.020, 0.026, 0.034), "Skin", root)
    for sx in (-1, 1):
        blob("Ear", (sx * 0.110, 0.006, -0.005), (0.018, 0.026, 0.036), "Skin", root)
        blob("Eye", (sx * 0.040, -0.110, 0.018), (0.014, 0.008, 0.009), "Eye", root, 12, 8)
        rod("Brow", [(sx * 0.018, -0.118, 0.040), (sx * 0.045, -0.115, 0.046), (sx * 0.068, -0.100, 0.040)], 0.0058, "Hair", root)
    rod("Mouth", [(-0.030, -0.106, -0.058), (0, -0.113, -0.056), (0.030, -0.106, -0.058)], 0.0055, "Lip", root)

    def hair(p):
        if p.y < -0.25 and p.z < 0.55:
            p.y = -0.25
            p *= 0.92
        if p.z < -0.58:
            p.z = -0.58
        return p

    blob("Hair", (0, 0.010, 0.012), (0.113, 0.122, 0.147), "Hair", root, 32, 24, hair)
    return root


def dome(name, center, scale, material, root, floor=0.0):
    def cut(p):
        if p.z < floor:
            k = math.sqrt(max(0, 1 - floor * floor)) / max(1e-4, math.sqrt(p.x * p.x + p.y * p.y))
            p.x *= min(k, 1)
            p.y *= min(k, 1)
            p.z = floor
        return p
    return blob(name, center, scale, material, root, 36, 24, cut)


def peak(name, material, root, z, reach, width):
    outer, inner = [], []
    for i in range(17):
        a = math.pi * (i / 16)
        outer.append((width * math.cos(a), -0.075 - reach * math.sin(a) ** 0.8, z - 0.016 * math.sin(a)))
        inner.append((width * 0.9 * math.cos(a), -0.075 - 0.045 * math.sin(a), z + 0.004))
    bm = bmesh.new()
    top = [bm.verts.new(p) for p in outer]
    back = [bm.verts.new(p) for p in inner]
    for i in range(16):
        bm.faces.new((top[i], top[i + 1], back[i + 1], back[i]))
    bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=0.011)
    finish(name, bm, [material], root, angle=50)
    rod(name + "Edge", outer, 0.007, "Trim", root)


def build_cap():
    root = part("Cap")
    dome("Crown", (0, 0.004, 0.052), (0.122, 0.134, 0.116), "Navy", root)
    peak("Peak", "Navy", root, 0.062, 0.115, 0.098)
    blob("Button", (0, 0.004, 0.168), (0.015, 0.015, 0.009), "Trim", root)
    blob("Badge", (0, -0.126, 0.100), (0.028, 0.008, 0.026), "Trim", root)
    return root


def build_helmet():
    root = part("Helmet")
    dome("Shell", (0, 0.008, 0.042), (0.140, 0.154, 0.140), "Navy", root, -0.02)
    dome("Back", (0, 0.044, 0.030), (0.134, 0.122, 0.125), "Navy", root, -0.62)
    for sx in (-1, 1):
        blob("EarGuard", (sx * 0.126, 0.012, -0.010), (0.024, 0.066, 0.072), "Navy", root)
        blob("Vent", (sx * 0.076, -0.050, 0.156), (0.012, 0.036, 0.008), "Grille", root)
    rod("Ridge", [(0, -0.140 * math.cos(a) + 0.008, 0.042 + 0.146 * math.sin(a)) for a in [math.radians(d) for d in range(10, 171, 16)]], 0.011, "Trim", root)
    peak("Visor", "Navy", root, 0.052, 0.098, 0.112)
    for z, r in ((0.004, 0.152), (-0.034, 0.158), (-0.072, 0.150), (-0.108, 0.128)):
        rod("Bar", [(0.130 * math.sin(a), -r * math.cos(a) - 0.006, z) for a in [math.radians(d) for d in range(-90, 91, 12)]], 0.0058, "Grille", root)
    for a in (-42, -14, 14, 42):
        s, c = math.sin(math.radians(a)), math.cos(math.radians(a))
        rod("Upright", [(0.130 * s, -r * c - 0.006, z) for z, r in ((0.040, 0.140), (0.004, 0.152), (-0.034, 0.158), (-0.072, 0.150), (-0.108, 0.128))], 0.0048, "Grille", root)
    rod("Chin", [(-0.112, -0.012, -0.050), (-0.070, -0.095, -0.128), (0, -0.118, -0.140), (0.070, -0.095, -0.128), (0.112, -0.012, -0.050)], 0.010, "Navy", root)
    return root


def build_leg():
    root = part("Leg")
    n = 28
    sections = [(0.035, 0.088, 0.098), (-0.06, 0.103, 0.112), (-0.20, 0.092, 0.100), (-0.34, 0.072, 0.078),
                (-0.42, 0.067, 0.074), (-0.50, 0.070, 0.082, 0, 0.008), (-0.62, 0.058, 0.066, 0, 0.004), (-0.75, 0.048, 0.052)]
    rings = [ellipse(s[0], s[1], s[2], n, *(s[3:] if len(s) > 3 else (0, 0))) for s in sections]
    loft("Trouser", rings, ["Pants", "Trim"], root, angle=60, face_mat=stripe_mat(n, 9), uv=lambda r, i, p: (i / n * 2, p[2] * 3))
    tube("Sock", [(-0.73, 0.05, 0.054), (-0.775, 0.047, 0.052), (-0.80, 0.042, 0.046)], "White", root)
    return root


def build_shoe():
    root = part("Shoe")

    def last(p):
        if p.z < -0.30:
            p.z = -0.30
        if p.y < 0:
            p.z *= 1 - 0.35 * (-p.y)
            p.x *= 1 - 0.16 * p.y * p.y
        return p

    blob("ShoeUpper", (0, -0.035, -0.002), (0.078, 0.165, 0.072), "White", root, 32, 20, last)
    blob("Sole", (0, -0.035, -0.030), (0.083, 0.171, 0.016), "Sole", root, 32, 12)
    for sx in (-1, 1):
        rod("Flash", [(sx * 0.074, 0.055, -0.004), (sx * 0.079, -0.03, 0.004), (sx * 0.064, -0.13, -0.006)], 0.008, "Trim", root)
    for k in range(4):
        y = -0.045 - k * 0.026
        rod("Lace", [(-0.026, y, 0.056 - k * 0.006), (0.026, y - 0.012, 0.055 - k * 0.006)], 0.0035, "Sole", root)
    return root


def build_pad():
    root = part("Pad")
    # seven vertical cane ridges with a padded knee roll
    for k, x in enumerate([-0.084 + 0.028 * i for i in range(7)]):
        curve = 0.030 * (x / 0.09) ** 2
        rod("Cane%d" % k, [(x, -0.042 + curve, -0.27), (x, -0.052 + curve, -0.20), (x, -0.050 + curve, -0.04), (x, -0.050 + curve, 0.02)], 0.0158, "White", root, 10)
    for z, dy, r in ((0.045, -0.052, 0.029), (0.095, -0.066, 0.033), (0.148, -0.050, 0.029)):
        rod("Roll", [(x, dy + 0.040 * (x / 0.1) ** 2, z) for x in (-0.104, -0.07, -0.035, 0, 0.035, 0.07, 0.104)], r, "White", root, 14)
    for k, x in enumerate((-0.072, -0.036, 0, 0.036, 0.072)):
        rod("Hat%d" % k, [(x, -0.040 + 0.028 * (x / 0.09) ** 2, z) for z in (0.175, 0.24, 0.29)], 0.019, "White", root, 10)
    for sx in (-1, 1):
        rod("Wing", [(sx * 0.100, -0.006, z) for z in (-0.25, -0.1, 0.05, 0.2, 0.27)], 0.020, "White", root, 10)
    box("Back", (0, -0.012, 0.01), (0.192, 0.040, 0.56), "White", root, 0.012)
    for z in (-0.19, -0.02, 0.17):
        box("Strap", (0, 0.052, z), (0.196, 0.014, 0.034), "Navy", root)
        for sx in (-1, 1):
            box("StrapSide", (sx * 0.097, 0.020, z), (0.012, 0.072, 0.034), "Navy", root)
    box("Label", (0, -0.070, -0.175), (0.092, 0.008, 0.040), "Trim", root)
    return root


def build_arm():
    root = part("Arm")
    tube("Sleeve", [(0.040, 0.060, 0.064), (-0.04, 0.074, 0.078), (-0.16, 0.062, 0.064), (-0.27, 0.052, 0.054)], "Kit", root)
    tube("Cuff", [(-0.250, 0.055, 0.057), (-0.285, 0.053, 0.055), (-0.295, 0.046, 0.048)], "Trim", root)
    tube("Forearm", [(-0.28, 0.044, 0.046), (-0.38, 0.047, 0.050), (-0.52, 0.036, 0.036), (-0.63, 0.027, 0.029)], "Skin", root)
    blob("Palm", (0, 0, -0.685), (0.032, 0.042, 0.058), "Skin", root)
    for k in range(4):
        y = -0.027 + 0.018 * k
        rod("Finger%d" % k, [(0, y, -0.71), (0.004, y, -0.755), (0.014, y, -0.778)], 0.0095, "Skin", root)
    rod("Thumb", [(0.012, -0.034, -0.665), (0.026, -0.052, -0.70), (0.026, -0.052, -0.725)], 0.0115, "Skin", root)
    return root


def build_upper():
    """Unit length from the joint down -Z, so the game can stretch it between two points."""
    root = part("Upper")
    tube("SleeveU", [(0.06, 0.060, 0.064), (-0.12, 0.074, 0.078), (-0.55, 0.060, 0.062), (-1.04, 0.050, 0.052)], "Kit", root, uv_scale=(2, 1))
    tube("CuffU", [(-0.90, 0.055, 0.057), (-1.03, 0.053, 0.055)], "Trim", root)
    return root


def build_fore():
    root = part("Fore")
    tube("ForeSkin", [(0.05, 0.047, 0.049), (-0.28, 0.048, 0.051), (-0.68, 0.035, 0.036), (-1.0, 0.029, 0.031)], "Skin", root)
    blob("Elbow", (0, 0, 0), (0.049, 0.051, 0.06), "Skin", root)
    return root


def build_glove():
    """Batting glove closed around a handle that runs along Z."""
    root = part("Glove")
    blob("Fist", (0.008, 0.008, 0), (0.046, 0.046, 0.052), "White", root)
    for k in range(4):
        z = 0.033 - k * 0.022
        for a0 in (150, 215, 280):
            pts = [(0.046 * math.cos(math.radians(a)), 0.046 * math.sin(math.radians(a)), z) for a in range(a0, a0 + 56, 14)]
            rod("Roll%d" % k, pts, 0.0125, "White", root)
    rod("ThumbRoll", [(0.040, -0.016, -0.03), (0.026, -0.044, 0.005), (0.004, -0.050, 0.035)], 0.017, "White", root)
    tube("Wrist", [(-0.02, 0.028, 0.028, 0.05, 0.026), (0.018, 0.036, 0.036, 0.04, 0.018), (0.04, 0.032, 0.032, 0.04, 0.018)], "Trim", root)
    return root


def build_keeper_glove():
    root = part("KeeperGlove")
    blob("Palm", (0, 0, -0.01), (0.092, 0.046, 0.095), "White", root)
    for k in range(4):
        x = -0.060 + 0.040 * k
        rod("Finger%d" % k, [(x, 0, 0.04), (x * 1.12, -0.012, 0.115), (x * 1.18, -0.036, 0.152)], 0.022, "White", root, 10)
        blob("Tip%d" % k, (x * 1.19, -0.040, 0.156), (0.024, 0.024, 0.024), "Trim", root, 12, 8)
    rod("Thumb", [(-0.07, -0.005, -0.04), (-0.125, -0.02, 0.02), (-0.135, -0.035, 0.085)], 0.026, "White", root, 10)
    rod("Web", [(-0.125, -0.028, 0.045), (-0.095, -0.025, 0.085), (-0.068, -0.02, 0.10)], 0.012, "Trim", root)
    tube("Cuff", [(-0.165, 0.070, 0.052), (-0.11, 0.064, 0.046), (-0.08, 0.070, 0.048)], "Trim", root)
    return root


PLAYER_PARTS = (build_torso, build_head, build_cap, build_helmet, build_leg, build_shoe, build_pad,
                build_arm, build_upper, build_fore, build_glove, build_keeper_glove)


# ------------------------------------------------------------------ floodlight tower

def beam_between(bm, a, b, r, n=6):
    a, b = Vector(a), Vector(b)
    d = (b - a)
    L = d.length
    q = d.to_track_quat("Z", "Y")
    rings = []
    for t in (0, 1):
        ring = []
        for i in range(n):
            p = Vector((r * math.cos(TAU * i / n), r * math.sin(TAU * i / n), L * t))
            ring.append(bm.verts.new(a + q @ p))
        rings.append(ring)
    for i in range(n):
        bm.faces.new((rings[0][i], rings[0][(i + 1) % n], rings[1][(i + 1) % n], rings[1][i]))


def build_tower():
    mat("TowerSteel", (0.30, 0.34, 0.42), 0.38, metal=0.85)
    mat("TowerDark", (0.05, 0.07, 0.12), 0.45, metal=0.6)
    mat("LampHousing", (0.10, 0.11, 0.14), 0.35, metal=0.7)
    mat("LampLens", (1.0, 0.98, 0.92), 0.1, emit=(1.0, 0.96, 0.86), power=6.0)
    mat("TowerLED", (0.3, 0.8, 1.0), 0.2, emit=(0.25, 0.75, 1.0), power=3.0)
    root = empty("Floodlight")
    # lattice mast: four legs tapering, with cross braces
    H = 26.0
    def leg(z, sx, sy):
        w = 2.2 - 1.25 * (z / H)
        return (sx * w / 2, sy * w / 2, z)
    bm = bmesh.new()
    for sx in (-1, 1):
        for sy in (-1, 1):
            beam_between(bm, leg(0, sx, sy), leg(H, sx, sy), 0.16, 8)
    segs = 13
    for k in range(segs):
        z0, z1 = H * k / segs, H * (k + 1) / segs
        for sx in (-1, 1):
            beam_between(bm, leg(z0, sx, -1), leg(z1, sx, 1), 0.06, 5)
            beam_between(bm, leg(z0, sx, 1), leg(z1, sx, -1), 0.06, 5)
            beam_between(bm, leg(z0, -1, sx), leg(z1, 1, sx), 0.06, 5)
            beam_between(bm, leg(z0, 1, sx), leg(z1, -1, sx), 0.06, 5)
        for sx, sy, tx, ty in ((-1, -1, 1, -1), (1, -1, 1, 1), (1, 1, -1, 1), (-1, 1, -1, -1)):
            beam_between(bm, leg(z1, sx, sy), leg(z1, tx, ty), 0.055, 5)
    finish("Mast", bm, ["TowerSteel"], root, angle=60)
    # concrete plinth
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * 3.4, v.co.y * 3.4, 0.6 + v.co.z * 1.2))
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.12, segments=2)
    finish("Plinth", bm, ["TowerDark"], root)
    # lamp head: a slightly curved bank of lamps, facing -Y (toward the field)
    head = empty("Head", root)
    bm = bmesh.new()
    cols, rows = 6, 4
    W, Hh = 9.2, 4.6
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * (W + 0.5), v.co.y * 0.7, H + 1.6 + v.co.z * (Hh + 0.5)))
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.1, segments=2)
    finish("HeadFrame", bm, ["LampHousing"], head)
    for c in range(cols):
        for r in range(rows):
            x = -W / 2 + W * (c + 0.5) / cols
            z = H + 1.6 - Hh / 2 + Hh * (r + 0.5) / rows
            bm = bmesh.new()
            # lamp can: short cylinder facing -Y
            rings = []
            for yy, rad in ((0.36, 0.30), (-0.30, 0.36), (-0.40, 0.34)):
                rings.append([(x + rad * math.cos(TAU * i / 16), yy, z + rad * math.sin(TAU * i / 16)) for i in range(16)])
            vr = [[bm.verts.new(p) for p in ring] for ring in rings]
            for a, b in zip(vr, vr[1:]):
                for i in range(16):
                    bm.faces.new((a[i], a[(i + 1) % 16], b[(i + 1) % 16], b[i]))
            bm.faces.new(list(reversed(vr[0])))
            finish(f"Lamp{c}{r}", bm, ["LampHousing"], head, angle=50)
            bm = bmesh.new()
            bm.faces.new([bm.verts.new((x + 0.31 * math.cos(TAU * i / 16), -0.405, z + 0.31 * math.sin(TAU * i / 16))) for i in range(16)])
            finish(f"Lens{c}{r}", bm, ["LampLens"], head, smooth=False)
    # LED accent strip along the top of the head
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * (W + 0.6), -0.38 + v.co.y * 0.06, H + 1.6 + (Hh + 0.5) / 2 + 0.12 + v.co.z * 0.12))
    finish("HeadLED", bm, ["TowerLED"], head, smooth=False)
    # gantry platform under the head
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * 3.2, v.co.y * 2.2, H - 0.9 + v.co.z * 0.14))
    finish("Gantry", bm, ["TowerSteel"], root, smooth=False)
    rail = bmesh.new()
    for sx in (-1, 1):
        for sy in (-1, 1):
            beam_between(rail, (sx * 1.55, sy * 1.05, H - 0.85), (sx * 1.55, sy * 1.05, H + 0.15), 0.04, 5)
    for z in (H + 0.15, H - 0.35):
        for sy in (-1, 1):
            beam_between(rail, (-1.55, sy * 1.05, z), (1.55, sy * 1.05, z), 0.035, 5)
        for sx in (-1, 1):
            beam_between(rail, (sx * 1.55, -1.05, z), (sx * 1.55, 1.05, z), 0.035, 5)
    finish("GantryRail", rail, ["TowerSteel"], root, angle=60)
    return root



# ------------------------------------------------------------------ boundary rope

def build_rope():
    """Braided three-strand rope of radius 58 (the game's rope distance) with sponsor cushions."""
    tmat("RopeWhite", "rope.jpg", "rope_n.png", rough=0.7, strength=1.1)
    mat("RopeShade", (0.62, 0.02, 0.04), 0.6)
    tmat("Cushion", "band.jpg", rough=0.5)
    mat("CushionEnd", (0.012, 0.022, 0.09), 0.55)
    root = empty("Rope")
    R, tr, sr = 58.0, 0.17, 0.105
    seg, around, strands = 960, 8, 3
    for strand in range(strands):
        rings = []
        for i in range(seg):
            a = TAU * i / seg
            twist = a * R / (tr * 2.4) + strand * TAU / strands
            ring = []
            for k in range(around):
                b = TAU * k / around
                rr = R + tr * 0.62 * math.cos(twist) + sr * math.cos(b)
                zz = tr * 0.95 + tr * 0.62 * math.sin(twist) + sr * math.sin(b)
                ring.append((rr * math.cos(a), rr * math.sin(a), zz))
            rings.append(ring)
        rings.append(rings[0])
        loft("Strand%d" % strand, rings, ["RopeWhite"], root, caps=False, angle=70,
             uv=lambda r, i, p: (i / around, r * 0.7))
    # triangular foam cushions just outside the rope
    count = 48
    for c in range(count):
        a0 = TAU * (c + 0.06) / count
        a1 = TAU * (c + 0.94) / count
        steps = 12
        rings = []
        for s in range(steps + 1):
            a = a0 + (a1 - a0) * s / steps
            rings.append([(r * math.cos(a), r * math.sin(a), z) for r, z in ((58.42, 0.02), (58.66, 0.52), (58.82, 0.52), (59.25, 0.02))])
        loft("Cushion%d" % c, rings, ["Cushion", "CushionEnd"], root, caps=True, smooth=False,
             face_mat=lambda k, i: 0 if i == 0 else 1,
             uv=lambda r, i, p: (1 - r / steps, 0.0 if i % 4 == 0 else 1.0))
    return root


# ------------------------------------------------------------------ export

def join_children(parent):
    bpy.context.view_layer.update()
    parts = [c for c in parent.children if c.type == "MESH"]
    if len(parts) < 2:
        if parts:
            parts[0].name = parent.name + "_Mesh"
        return
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    parts[0].name = parent.name + "_Mesh"


def export(filename, roots):
    for r in roots:
        join_children(r)
    os.makedirs(ROOT, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, filename), export_format="GLB", export_apply=True,
                              export_yup=True, export_image_format="AUTO")
    print("WROTE", filename, os.path.getsize(os.path.join(ROOT, filename)))


def preview(path, eye, target, lens=50, res=(900, 700)):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 32; scene.cycles.use_denoising = False
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.view_settings.view_transform = "AgX"
    world = bpy.data.worlds.new("sky")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.25, 0.32, 0.5, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0
    for rot, color, strength in (((50, 0, 30), (1, 0.95, 0.9), 4), ((65, 0, -140), (0.7, 0.8, 1), 2)):
        light = bpy.data.lights.new("sun", "SUN")
        light.energy, light.color = strength, color
        o = bpy.data.objects.new("sun", light)
        o.rotation_euler = [math.radians(v) for v in rot]
        scene.collection.objects.link(o)
    cam = bpy.data.cameras.new("cam")
    cam.lens = lens
    camera = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.location = eye
    camera.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    shot = next((a.split("=", 1)[1] for a in args if a.startswith("preview=")), None)
    clear(); r = build_bat(); export("cricket-bat.glb", [r])
    if shot:
        preview(shot + "_bat_face.png", (0.55, -1.7, -0.3), (0, 0, -0.46), 70)
        preview(shot + "_bat_back.png", (0.8, 1.6, -0.2), (0, 0, -0.46), 70)
    clear(); r = build_ball(); export("cricket-ball.glb", [r])
    if shot:
        preview(shot + "_ball.png", (0.14, -0.30, 0.12), (0, 0, 0), 60)
    clear(); r = build_wicket(); export("cricket-wicket.glb", [r])
    if shot:
        preview(shot + "_wicket.png", (0.45, -1.3, 0.8), (0, 0, 0.42), 60)
    clear(); player_materials()
    roots = [build() for build in PLAYER_PARTS]
    export("cricket-player.glb", roots)
    if shot:
        where = {"Torso": (0, 0, 0), "Head": (0, 0, 1.75), "Cap": (0, 0, 1.75), "Leg": (-0.13, 0, 0.88), "Shoe": (-0.13, 0, 0.08),
                 "Pad": (-0.13, -0.095, 0.32), "Arm": (-0.34, 0, 1.47), "Helmet": (0.75, 0, 1.75), "Glove": (0.6, 0, 1.0),
                 "KeeperGlove": (0.85, 0, 1.0), "Upper": (5, 0, 0), "Fore": (5, 0, 0)}
        for root in roots:
            root.location = where[root.name]
        head = bpy.data.objects["Head"]
        for name, loc, move in (("Head", (0.75, 0, 1.75), True),):
            extra = head.children[0].copy()
            extra.parent = None
            extra.location = loc
            bpy.context.scene.collection.objects.link(extra)
        preview(shot + "_player.png", (0.9, -3.4, 1.7), (0.2, 0, 1.0), 62, (900, 900))
        preview(shot + "_player_back.png", (-0.6, 3.4, 1.7), (0.1, 0, 1.0), 62, (900, 900))
    clear(); r = build_tower(); export("cricket-floodlight.glb", [r, bpy.data.objects["Head"]])
    clear(); r = build_rope(); export("cricket-rope.glb", [r])
    if shot:
        preview(shot + "_rope.png", (53.5, -2.2, 1.8), (58.0, 0, 0.2), 45)


main()
