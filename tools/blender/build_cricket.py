"""Cricket Smash art: English willow bat, leather ball, LED stumps and bails, and floodlight towers.

Run: blender -b -P tools/blender/build_cricket.py [-- preview=/tmp/cricket]
Models are authored in metres-like game units with Z up; the glTF export turns Z up into Y up.
The bat hangs down -Z from its grip so it drops straight into the batter's hands.
The wicket keeps its bails under a separate "Bails" empty so the game can knock them flying.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "models"))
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


def loft(name, rings, mats, parent=None, caps=True, face_mat=None, smooth=True, angle=32):
    """rings: list of lists of (x, y, z) with equal length, closed loops."""
    bm = bmesh.new()
    vr = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(rings[0])
    for a, b in zip(vr, vr[1:]):
        for i in range(n):
            f = bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
            if face_mat:
                f.material_index = face_mat(i, n)
    if caps:
        bm.faces.new(list(reversed(vr[0])))
        bm.faces.new(vr[-1])
    return finish(name, bm, mats, parent, smooth, angle)


def rounded_rect(w, d, r, seg=4, cx=0.0, cy=0.0):
    """Closed loop of a rounded rectangle in XY, counter-clockwise."""
    pts = []
    hw, hd = w / 2 - r, d / 2 - r
    corners = [(hw, hd, 0), (-hw, hd, 90), (-hw, -hd, 180), (hw, -hd, 270)]
    for x, y, a0 in corners:
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cx + x + r * math.cos(a), cy + y + r * math.sin(a)))
    return pts


# ------------------------------------------------------------------ bat

def bat_materials():
    mat("Willow", (0.86, 0.66, 0.38), 0.42, coat=0.25)
    mat("WillowEdge", (0.74, 0.53, 0.28), 0.5)
    mat("Cane", (0.80, 0.62, 0.36), 0.55)
    mat("Grip", (0.035, 0.035, 0.045), 0.62)
    mat("GripRidge", (0.08, 0.08, 0.095), 0.5)
    mat("GripBand", (0.72, 0.03, 0.05), 0.4, coat=0.4)
    mat("StickerRed", (0.70, 0.015, 0.03), 0.3, coat=0.6)
    mat("StickerGold", (0.95, 0.70, 0.18), 0.28, metal=0.6)
    mat("StickerNavy", (0.02, 0.05, 0.18), 0.3, coat=0.6)
    mat("ToeGuard", (0.05, 0.05, 0.06), 0.45)
    mat("Rubber", (0.9, 0.9, 0.92), 0.5)


def blade_section(z, w, thick, spine, face_round=0.004):
    """Cross-section of the blade: flat hitting face at -Y, V-ridge spine on the back (+Y)."""
    hw = w / 2
    edge = thick * 0.42  # edge thickness at the sides
    pts = []
    # face, left edge -> right edge (slightly crowned)
    nf = 10
    for i in range(nf + 1):
        x = -hw + w * i / nf
        y = -thick * 0.30 - face_round * (1 - (x / hw) ** 2)
        pts.append((x, y))
    # right edge up
    pts.append((hw + 0.0015, -thick * 0.30 + edge * 0.5))
    # back: right edge -> spine -> left edge, the classic V ridge
    nb = 14
    for i in range(nb + 1):
        x = hw - w * i / nb
        t = abs(x) / hw
        ridge = spine * max(0.0, 1 - t) ** 1.35
        swell = thick * 0.10 * math.sin(math.pi * t)  # shoulders either side of the spine
        pts.append((x, -thick * 0.30 + edge + ridge + swell))
    pts.append((-hw - 0.0015, -thick * 0.30 + edge * 0.5))
    return pts


def build_bat():
    bat_materials()
    root = empty("Bat")
    # Blade profile along its length (z). Shoulder near -0.40, toe near -0.95.
    keys = [
        # z, width, thickness, spine height
        (-0.950, 0.118, 0.030, 0.010),  # toe, angled/rounded off
        (-0.940, 0.140, 0.040, 0.016),
        (-0.925, 0.152, 0.048, 0.024),
        (-0.880, 0.158, 0.052, 0.034),
        (-0.760, 0.160, 0.054, 0.040),
        (-0.640, 0.158, 0.052, 0.038),
        (-0.540, 0.150, 0.046, 0.030),
        (-0.470, 0.128, 0.040, 0.022),
        (-0.420, 0.092, 0.034, 0.014),
        (-0.392, 0.056, 0.030, 0.008),
    ]

    def sample(z):
        ks = sorted(keys)
        if z <= ks[0][0]:
            return ks[0][1:]
        if z >= ks[-1][0]:
            return ks[-1][1:]
        for a, b in zip(ks, ks[1:]):
            if a[0] <= z <= b[0]:
                t = (z - a[0]) / (b[0] - a[0])
                t = t * t * (3 - 2 * t)
                return tuple(a[i] + (b[i] - a[i]) * t for i in range(1, 4))

    zs = []
    z = -0.950
    while z < -0.392:
        zs.append(z)
        z += 0.012
    zs.append(-0.392)
    rings = []
    for z in zs:
        w, thick, spine = sample(z)
        rings.append([(x, y, z) for x, y in blade_section(z, w, thick, spine)])
    loft("Blade", rings, ["Willow"], root)

    # Toe guard: thin rubber strip wrapping the toe.
    rings = []
    for z, s in ((-0.9535, 0.96), (-0.949, 1.0), (-0.936, 1.0), (-0.932, 0.985)):
        w, thick, spine = sample(max(z, -0.950))
        rings.append([(x * s * 1.02, y * s * 1.06, z) for x, y in blade_section(max(z, -0.950), w, thick, spine)])
    loft("ToeGuard", rings, ["ToeGuard"], root)

    # Face stickers: sponsor panel near the shoulder and stripes near the toe, sitting just proud of the face.
    def face_y(z, x=0.0):
        w, thick, spine = sample(z)
        return -thick * 0.30 - 0.004 * (1 - (x / (w / 2)) ** 2)

    def decal(name, z0, z1, width, material, lift=0.0012):
        y = min(face_y(z0), face_y(z1)) - lift
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1)
        for v in bm.verts:
            v.co = Vector((v.co.x * width, y - (v.co.y + 0.5) * 0.0008, (z0 + z1) / 2 + v.co.z * (z1 - z0)))
        finish(name, bm, [material], root, smooth=False)

    decal("StickerMain", -0.520, -0.425, 0.112, "StickerRed", 0.0014)
    decal("StickerGold", -0.500, -0.492, 0.112, "StickerGold", 0.0022)
    decal("StickerGold2", -0.452, -0.444, 0.112, "StickerGold", 0.0022)
    decal("StickerNavy", -0.486, -0.458, 0.050, "StickerNavy", 0.0022)
    for i, z in enumerate((-0.905, -0.885, -0.865)):
        decal(f"ToeStripe{i}", z, z + 0.009, 0.128, "StickerRed" if i != 1 else "StickerNavy", 0.0014)

    # Splice and cane handle: oval cane with rubber grip and chevron ridges.
    def oval_ring(z, rx, ry, n=20):
        return [(rx * math.cos(TAU * i / n), ry * math.sin(TAU * i / n), z) for i in range(n)]

    loft("Handle", [oval_ring(z, 0.0175, 0.0155) for z in (-0.41, -0.36, -0.2, -0.02, 0.012)], ["Cane"], root)
    # rubber grip sleeve
    loft("Grip", [oval_ring(z, 0.0225, 0.0205) for z in (-0.345, -0.335, -0.02, 0.004)], ["Grip"], root)
    # grip knob at the top
    rings = []
    for z, s in ((0.004, 1.0), (0.012, 1.12), (0.024, 1.14), (0.032, 0.9), (0.035, 0.4)):
        rings.append(oval_ring(z, 0.0225 * s, 0.0205 * s))
    loft("GripKnob", rings, ["Grip"], root)
    # coloured grip bands
    for z0, z1, m in ((-0.345, -0.330, "GripBand"), (-0.030, -0.012, "GripBand")):
        loft("GripBand", [oval_ring(z0, 0.0232, 0.0212), oval_ring(z1, 0.0232, 0.0212)], [m], root)
    # chevron ridges: two helical ribs winding opposite ways make a diamond chevron pattern
    for direction in (1, -1):
        bm = bmesh.new()
        steps = 90
        turns = 2.6
        prev = None
        for k in range(steps + 1):
            t = k / steps
            z = -0.326 + 0.292 * t
            a = direction * turns * TAU * t
            ring = []
            for j, (da, rr) in enumerate(((0, 0.0), (0.10, 0.0026), (0.0, 0.0))):
                aa = a + da - 0.05
                ring.append(bm.verts.new(((0.0225 + rr) * math.cos(aa), (0.0205 + rr) * math.sin(aa), z + (j - 1) * 0.0022)))
            if prev:
                for j in range(2):
                    bm.faces.new((prev[j], prev[j + 1], ring[j + 1], ring[j]))
            prev = ring
        finish(f"Chevron{direction}", bm, ["GripRidge"], root)
    # splice collar where handle meets blade
    loft("Splice", [oval_ring(-0.405, 0.026, 0.020), oval_ring(-0.38, 0.024, 0.019), oval_ring(-0.345, 0.0228, 0.0208)], ["Rubber"], root)
    return root


# ------------------------------------------------------------------ ball

def build_ball():
    mat("Leather", (0.34, 0.008, 0.016), 0.22, coat=0.85)
    mat("Seam", (0.80, 0.76, 0.66), 0.6)
    mat("Stitch", (0.93, 0.91, 0.84), 0.55)
    R = 0.084
    root = empty("Ball")
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=40, v_segments=24, radius=R)
    finish("LeatherBall", bm, ["Leather"], root, angle=80)
    # raised seam band around the equator (XY plane)
    rings = []
    for a_deg, rr in ((-90, R - 0.002), (-62, R + 0.0022), (-30, R + 0.0042), (0, R + 0.0048), (30, R + 0.0042), (62, R + 0.0022), (90, R - 0.002)):
        a = math.radians(a_deg)
        ring = []
        for i in range(72):
            p = TAU * i / 72
            rad = rr * math.cos(a) if abs(a_deg) != 90 else R - 0.002
            ring.append((rad * math.cos(p), rad * math.sin(p), rr * math.sin(a) * 0.075))
        rings.append(ring)
    # seam profile: revolve a small bump
    prof = [(-0.0090, R - 0.003), (-0.0075, R + 0.0015), (-0.0045, R + 0.0040), (0.0, R + 0.0050), (0.0045, R + 0.0040), (0.0075, R + 0.0015), (0.0090, R - 0.003)]
    rings = [[(rad * math.cos(TAU * i / 72), rad * math.sin(TAU * i / 72), z) for i in range(72)] for z, rad in prof]
    loft("SeamBand", rings, ["Seam"], root, caps=False, angle=60)
    # stitches: six rows of raised slanted stitches, three each side of the seam
    bm = bmesh.new()
    count = 64
    for row, (off, tilt) in enumerate(((-0.0125, 0.55), (-0.0098, 0.55), (0.0098, -0.55), (0.0125, -0.55))):
        for k in range(count):
            p = TAU * (k + 0.5 * (row % 2)) / count
            radial = Vector((math.cos(p), math.sin(p), 0))
            tangent = Vector((-math.sin(p), math.cos(p), 0))
            up = Vector((0, 0, 1))
            c = radial * (R + 0.0006) + up * off
            d = (tangent * math.cos(tilt) + up * math.sin(tilt)).normalized()
            side = d.cross(radial).normalized()
            L, W, H = 0.0046, 0.0013, 0.0016
            verts = []
            for sz in (-1, 1):
                for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    verts.append(bm.verts.new(c + d * (L / 2 * sx) + side * (W / 2 * sy) + radial * (H * (sz + 1) / 2) - radial * 0.0008 * (1 - sz) / 2 * 0))
            b = verts[:4]
            t = verts[4:]
            bm.faces.new(t)
            bm.faces.new(list(reversed(b)))
            for i in range(4):
                bm.faces.new((b[i], b[(i + 1) % 4], t[(i + 1) % 4], t[i]))
    finish("Stitches", bm, ["Stitch"], root, angle=50)
    return root


# ------------------------------------------------------------------ stumps and bails

def build_wicket():
    mat("Ash", (0.88, 0.74, 0.48), 0.38, coat=0.3)
    mat("AshDark", (0.62, 0.46, 0.26), 0.45)
    mat("StumpLED", (0.2, 0.9, 0.6), 0.25, emit=(0.15, 1.0, 0.55), power=2.2)
    mat("BailLED", (1.0, 0.32, 0.12), 0.22, metal=0.35, emit=(1.0, 0.22, 0.05), power=3.0)
    mat("BailMetal", (0.85, 0.86, 0.9), 0.18, metal=1.0)
    root = empty("Wicket")
    H = 0.755
    for idx, x in enumerate((-0.105, 0.0, 0.105)):
        prof = [
            (0.000, 0.0125), (0.006, 0.0195), (0.020, 0.0205), (0.66, 0.0205),
            (0.70, 0.0195), (0.735, 0.0165), (0.752, 0.0125), (0.758, 0.006),
        ]
        rings = []
        for z, r in prof:
            ring = []
            for i in range(24):
                a = TAU * i / 24
                # slight octagonal chamfer: flatten a touch between flutes
                ring.append((x + r * math.cos(a), r * math.sin(a), z))
            rings.append(ring)
        loft(f"Stump{idx}", rings, ["Ash"], root, angle=40)
        # ferrule band near the base
        rings = []
        for z, r in ((0.018, 0.0208), (0.034, 0.0212), (0.040, 0.0208)):
            rings.append([(x + r * math.cos(TAU * i / 24), r * math.sin(TAU * i / 24), z) for i in range(24)])
        loft(f"StumpBand{idx}", rings, ["AshDark"], root, caps=False)
        # LED strip set into the front face (-Y) of each stump
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1)
        for v in bm.verts:
            v.co = Vector((x + v.co.x * 0.0075, -0.0192 + v.co.y * 0.003, 0.36 + v.co.z * 0.52))
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.0012, segments=2)
        finish(f"StumpLED{idx}", bm, ["StumpLED"], root)
    # bails: two LED bails, each with a barrel and two spigots, under their own empty
    bails = empty("Bails", root)
    for bi, cx in enumerate((-0.0525, 0.0525)):
        prof = [(-0.056, 0.004), (-0.052, 0.0075), (-0.040, 0.0075), (-0.036, 0.0125), (-0.030, 0.0145),
                (0.030, 0.0145), (0.036, 0.0125), (0.040, 0.0075), (0.052, 0.0075), (0.056, 0.004)]
        rings = []
        for u, r in prof:
            rings.append([(cx + u, r * math.cos(TAU * i / 20), 0.7725 + r * math.sin(TAU * i / 20)) for i in range(20)])
        loft(f"Bail{bi}", rings, ["BailLED"], bails, angle=45)
        for sx in (-1, 1):
            rings = []
            for u in (0.030, 0.036):
                rings.append([(cx + sx * u, 0.0132 * math.cos(TAU * i / 20), 0.7725 + 0.0132 * math.sin(TAU * i / 20)) for i in range(20)])
            loft(f"BailRing{bi}{sx}", rings, ["BailMetal"], bails, caps=False)
    return root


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
    """A twisted white boundary rope laid as a ring of radius 58 (the game's rope distance)."""
    mat("RopeWhite", (0.93, 0.92, 0.88), 0.72)
    mat("RopeShade", (0.78, 0.77, 0.72), 0.78)
    root = empty("Rope")
    R, tr, sr = 58.0, 0.17, 0.105
    seg, around, strands = 720, 8, 3
    for strand in range(strands):
        rings = []
        for i in range(seg):
            a = TAU * i / seg
            twist = a * R / (tr * 1.9) + strand * TAU / strands
            ring = []
            for k in range(around):
                b = TAU * k / around
                ox = tr * 0.62 * math.cos(twist)
                oy = tr * 0.62 * math.sin(twist)
                rr = R + ox + sr * math.cos(b) * 0.95
                zz = tr * 0.95 + oy + sr * math.sin(b) * 0.95
                ring.append((rr * math.cos(a), rr * math.sin(a), zz))
            rings.append(ring)
        rings.append(rings[0])
        loft(f"Strand{strand}", rings, ["RopeWhite" if strand != 1 else "RopeShade"], root, caps=False, angle=70)
    return root


# ------------------------------------------------------------------ export

def join_children(parent):
    bpy.context.view_layer.update()
    parts = [c for c in parent.children if c.type == "MESH"]
    if len(parts) < 2:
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
    bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, filename), export_format="GLB", export_apply=True, export_yup=True)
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
        preview(shot + "_bat_back.png", (0.7, 1.5, -0.1), (0, 0, -0.47), 60)
        preview(shot + "_bat_face.png", (0.55, -1.5, -0.15), (0, 0, -0.47), 60)
    if shot:
        preview(shot + "_bat_full_face.png", (0.35, -2.2, -0.46), (0, 0, -0.46), 50)
        preview(shot + "_bat_full_back.png", (0.6, 2.1, -0.2), (0, 0, -0.46), 50)
        preview(shot + "_bat_side.png", (2.2, 0.3, -0.3), (0, 0, -0.46), 50)
    clear(); r = build_ball(); export("cricket-ball.glb", [r])
    if shot:
        preview(shot + "_ball.png", (0.16, -0.24, 0.12), (0, 0, 0), 60)
    clear(); r = build_wicket(); export("cricket-wicket.glb", [r])
    if shot:
        preview(shot + "_wicket.png", (0.5, -1.1, 0.85), (0, 0, 0.4), 55)
    if shot:
        preview(shot + "_wicket_top.png", (0.35, -0.55, 1.05), (0, 0, 0.72), 55)
    clear(); r = build_tower(); export("cricket-floodlight.glb", [r, bpy.data.objects["Head"]])
    clear(); r = build_rope(); export("cricket-rope.glb", [r])
    if shot:
        preview(shot + "_rope.png", (58.0, -2.2, 1.3), (58.0, 0, 0.15), 50)
    if shot:
        preview(shot + "_tower.png", (22, -34, 20), (0, 0, 15), 45)


main()
