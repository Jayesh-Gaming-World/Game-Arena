"""Strike Zone art: sculpted bowling pin, pro bowling ball and beveled alley fixtures.

Run: blender -b -P tools/blender/build_strike_zone.py -- [preview=/tmp/strike]

Scene units are quarter metres, matching client/src/bowling/game.ts. Models are authored
with Z up; the glTF exporter turns Z up into the game's Y up. The pin stands on z = 0 and
is 1.52 tall, the ball is centred on the origin with radius 0.435, exactly like the
procedural shapes they replace, so every roll, fall and camera move stays the same.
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


def mat(name, color, rough=0.45, metal=0.0, emit=None, power=1.0, coat=0.0, coat_rough=0.05):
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
    b.inputs["Coat Roughness"].default_value = coat_rough
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    return m


def link(name, bm, mats, smooth=True, angle=32):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        mesh.materials.append(m)
    if smooth:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(angle))
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


def spline(keys, x):
    """Catmull-Rom through (x, value) keys sorted by x."""
    if x <= keys[0][0]:
        return keys[0][1]
    if x >= keys[-1][0]:
        return keys[-1][1]
    for i in range(len(keys) - 1):
        x1, v1 = keys[i]
        x2, v2 = keys[i + 1]
        if x1 <= x <= x2:
            break
    d = x2 - x1
    slope = (v2 - v1) / d
    m1 = (v2 - keys[i - 1][1]) / (x2 - keys[i - 1][0]) if i > 0 else slope
    m2 = (keys[i + 2][1] - v1) / (keys[i + 2][0] - x1) if i + 2 < len(keys) else slope
    t = (x - x1) / d
    t2, t3 = t * t, t * t * t
    return (2 * t3 - 3 * t2 + 1) * v1 + (t3 - 2 * t2 + t) * d * m1 + (-2 * t3 + 3 * t2) * d * m2


def resample(keys, steps):
    out = []
    for i in range(len(keys) - 1):
        a, b = keys[i][0], keys[i + 1][0]
        for s in range(steps):
            x = a + (b - a) * s / steps
            out.append((x, spline(keys, x)))
    out.append(keys[-1])
    return out


def lathe(name, profile, mats, segments=48, material_for=None, cap_bottom=False, cap_top=False):
    """Revolve (z, r) profile around Z. profile runs bottom to top."""
    bm = bmesh.new()
    rings = []
    for z, r in profile:
        if r < 1e-5:
            rings.append([bm.verts.new((0, 0, z))])
        else:
            rings.append([bm.verts.new((math.cos(TAU * i / segments) * r, math.sin(TAU * i / segments) * r, z)) for i in range(segments)])
    for k in range(len(rings) - 1):
        a, b = rings[k], rings[k + 1]
        zmid = (profile[k][0] + profile[k + 1][0]) / 2
        mi = material_for(zmid) if material_for else 0
        for i in range(segments):
            j = (i + 1) % segments
            if len(a) == 1 and len(b) == 1:
                continue
            if len(a) == 1:
                f = bm.faces.new((a[0], b[j], b[i]))
            elif len(b) == 1:
                f = bm.faces.new((a[i], a[j], b[0]))
            else:
                f = bm.faces.new((a[i], a[j], b[j], b[i]))
            f.material_index = mi
    if cap_bottom and len(rings[0]) > 1:
        bm.faces.new(list(reversed(rings[0]))).material_index = 0
    if cap_top and len(rings[-1]) > 1:
        bm.faces.new(rings[-1]).material_index = 0
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    return link(name, bm, mats)


def torus(name, major, minor, material, location=(0, 0, 0), rotation=None, seg=64, sides=10, scale=None):
    bm = bmesh.new()
    rings = []
    for i in range(seg):
        a = TAU * i / seg
        ring = []
        for k in range(sides):
            b = TAU * k / sides
            r = major + minor * math.cos(b)
            ring.append(bm.verts.new((math.cos(a) * r, math.sin(a) * r, minor * math.sin(b))))
        rings.append(ring)
    for i in range(seg):
        a, b = rings[i], rings[(i + 1) % seg]
        for k in range(sides):
            n = (k + 1) % sides
            bm.faces.new((a[k], b[k], b[n], a[n]))
    o = link(name, bm, [material])
    o.location = location
    if rotation is not None:
        o.rotation_euler = rotation
    if scale is not None:
        o.scale = scale
    return o


def rounded_box(name, size, material, location=(0, 0, 0), bevel=0.03, segments=3, rotation=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
    bmesh.ops.bevel(bm, geom=bm.edges[:] + bm.verts[:], offset=bevel, segments=segments, profile=0.7, affect="EDGES", clamp_overlap=True)
    o = link(name, bm, [material], angle=40)
    o.location = location
    if rotation is not None:
        o.rotation_euler = rotation
    return o


def cylinder(name, radius, depth, material, location=(0, 0, 0), rotation=None, segments=32, radius2=None, bevel=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segments, radius1=radius, radius2=radius if radius2 is None else radius2, depth=depth)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=bm.edges[:] + bm.verts[:], offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    o = link(name, bm, [material], angle=36)
    o.location = location
    if rotation is not None:
        o.rotation_euler = rotation
    return o


def join_by_material():
    """Bake transforms and merge meshes that share a material so the alley draws in a handful of calls."""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    groups = {}
    for o in list(bpy.context.scene.objects):
        if o.type == "MESH":
            groups.setdefault(o.data.materials[0].name if o.data.materials else "", []).append(o)
    for name, objs in groups.items():
        if len(objs) < 2:
            objs[0].name = name
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        objs[0].name = name


def export(filename):
    os.makedirs(ROOT, exist_ok=True)
    if "alley" in filename:
        join_by_material()
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, filename), export_format="GLB", export_apply=True, export_yup=True)
    print("wrote", filename, os.path.getsize(os.path.join(ROOT, filename)))


# ---------------------------------------------------------------- pin

PIN = [(0, .118), (.006, .14), (.016, .152), (.03, .166), (.07, .181), (.13, .19), (.22, .222), (.34, .24),
       (.46, .24), (.59, .206), (.70, .162), (.78, .136), (.86, .112), (.92, .096), (1.0, .0945),
       (1.05, .095), (1.16, .115), (1.27, .164), (1.33, .169), (1.36, .168), (1.44, .14), (1.495, .09), (1.52, 0)]
BANDS = ((0.925, 0.975), (1.02, 1.07))


def pin_radius(z):
    """Monotone cubic (Fritsch-Carlson) through the pin profile, no overshoot."""
    xs = [k[0] for k in PIN]
    ys = [k[1] for k in PIN]
    n = len(xs)
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    m = [d[0]] + [0.0] * (n - 2) + [d[-1]]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] <= 0:
            m[i] = 0.0
        else:
            w1 = 2 * h[i] + h[i - 1]
            w2 = h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    if z <= xs[0]:
        return ys[0]
    if z >= xs[-1]:
        return ys[-1]
    i = max(j for j in range(n - 1) if xs[j] <= z)
    t = (z - xs[i]) / h[i]
    t2, t3 = t * t, t * t * t
    return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
            + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])


def build_pin():
    clear()
    white = mat("PinWhite", (0.96, 0.94, 0.88), 0.18, coat=1.0, coat_rough=0.04)
    red = mat("PinRed", (0.62, 0.012, 0.022), 0.2, coat=0.9, coat_rough=0.06)
    base = mat("PinBase", (0.035, 0.03, 0.035), 0.7)
    crown = mat("PinCrown", (0.55, 0.56, 0.6), 0.3, 0.6)
    zs = [i * 0.0125 for i in range(int(1.52 / 0.0125) + 1)]
    for a, b in BANDS:
        zs += [a - 0.004, a, a + 0.004, b - 0.004, b, b + 0.004]
    zs += [0.003, 0.008]
    zs = sorted(set(round(z, 5) for z in zs if z <= 1.52))
    profile = [(0.0, 0.0)] + [(z, max(pin_radius(z), 0.0)) for z in zs]
    if profile[-1][1] > 1e-5:
        profile.append((1.52, 0.0))

    def pick(z):
        if z < 0.007:
            return 2
        return 1 if any(a <= z <= b for a, b in BANDS) else 0

    lathe("Pin", profile, [white, red, base, crown], segments=48, material_for=pick)
    # Slightly proud lacquered neck bands with bevelled edges, so the stripes catch the light.
    for a, b in BANDS:
        band = []
        steps = 6
        for i in range(steps + 1):
            z = a + (b - a) * i / steps
            lip = 0.0015 + 0.0035 * math.sin(math.pi * i / steps)
            band.append((z, pin_radius(z) + lip))
        lathe("PinBand", band, [red], segments=48)
    cylinder("PinCrownDisc", 0.03, 0.003, crown, location=(0, 0, 1.5185), segments=24)


# ---------------------------------------------------------------- ball

BALL_R = 0.435


def build_ball():
    clear()
    shell = mat("BallShell", (1.0, 1.0, 1.0), 0.12, 0.05, coat=1.0, coat_rough=0.02)
    hole = mat("BallHole", (0.012, 0.01, 0.018), 0.55)
    ring = mat("BallRing", (0.95, 0.62, 0.18), 0.22, 1.0)
    grip = mat("BallGrip", (0.05, 0.045, 0.06), 0.35, coat=0.4)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=64, v_segments=40, radius=BALL_R)
    ball = link("Ball", bm, [shell])

    # Three drilled finger holes on the front (+Y in Blender becomes -Z... exporter: (x, y, z) -> (x, z, -y)).
    # Put the grip on Blender -Y so it faces +Z in three.js? The procedural ball puts holes at +Z in three.
    # glTF export_yup maps Blender (x, y, z) to (x, z, -y): Blender -Y -> three +Z. So holes go on -Y.
    holes = [(-0.12, 0.19, 0.047), (0.04, 0.22, 0.047), (0.03, 0.015, 0.062)]
    for hx, hy, hr in holes:
        surf = Vector((hx, -math.sqrt(max(1e-6, BALL_R ** 2 - hx * hx - hy * hy)), hy))
        normal = surf.normalized()
        depth = 0.2
        cutter = cylinder("cut", hr, depth * 2, hole, segments=28)
        cutter.location = surf - normal * (depth - 0.012)
        cutter.rotation_euler = normal.to_track_quat("Z", "Y").to_euler()
        mod = ball.modifiers.new("hole", "BOOLEAN")
        mod.operation = "DIFFERENCE"
        mod.object = cutter
        mod.solver = "EXACT"
        bpy.context.view_layer.objects.active = ball
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)
        # Dark inner sleeve lining the hole.
        sleeve = cylinder("BallHoleSleeve", hr * 0.985, 0.17, hole, segments=28, radius2=hr * 0.9)
        sleeve.location = surf - normal * 0.085
        sleeve.rotation_euler = normal.to_track_quat("Z", "Y").to_euler()
        rim = torus("BallHoleRim", hr * 1.0, 0.006, grip, seg=32, sides=8)
        rim.location = surf - normal * 0.004
        rim.rotation_euler = normal.to_track_quat("Z", "Y").to_euler()

    # Assign the hole walls the dark sleeve material.
    mesh = ball.data
    for poly in mesh.polygons:
        c = poly.center
        if c.length < BALL_R - 0.012:
            poly.material_index = 1
    mesh.materials.append(hole)

    # Engraved gold pinstripes: thin bands lying on the surface, following the two tilted rings of the original ball.
    tilt = Matrix.Rotation(0.45, 4, "X") @ Matrix.Rotation(0.57, 4, "Y")
    conv = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
    tilt = conv @ tilt @ conv.inverted()
    for s_ in (-1, 1):
        bm = bmesh.new()
        seg, rows = 128, 3
        grid = []
        for k in range(rows):
            h = s_ * 0.15 + (k - 1) * 0.009
            rr = math.sqrt(max(0.0, BALL_R ** 2 - h * h)) + 0.0012
            ringv = []
            for i in range(seg):
                a_ = TAU * i / seg
                v = tilt @ Vector((math.cos(a_) * rr, math.sin(a_) * rr, h))
                ringv.append(bm.verts.new(v))
            grid.append(ringv)
        for k in range(rows - 1):
            for i in range(seg):
                j = (i + 1) % seg
                bm.faces.new((grid[k][i], grid[k][j], grid[k + 1][j], grid[k + 1][i]))
        link("BallRing", bm, [ring])


# ---------------------------------------------------------------- alley fixtures

def build_alley():
    clear()
    dark = mat("AlleyDark", (0.018, 0.016, 0.035), 0.42, 0.3, coat=0.4)
    panel = mat("AlleyPanel", (0.05, 0.035, 0.1), 0.38, 0.2, coat=0.5)
    chrome = mat("AlleyChrome", (0.72, 0.74, 0.8), 0.14, 1.0)
    gold = mat("AlleyGold", (0.95, 0.62, 0.2), 0.24, 1.0)
    rubber = mat("AlleyRubber", (0.02, 0.02, 0.025), 0.8)
    cyan = mat("AlleyCyan", (0.05, 0.6, 0.8), 0.3, emit=(0.1, 0.8, 1.0), power=3.0)
    violet = mat("AlleyViolet", (0.35, 0.12, 0.8), 0.3, emit=(0.5, 0.2, 1.0), power=2.6)
    warm = mat("AlleyWarm", (0.9, 0.7, 0.4), 0.3, emit=(1.0, 0.78, 0.5), power=2.4)
    seat = mat("AlleySeat", (0.12, 0.03, 0.2), 0.5, coat=0.3)
    maple = mat("AlleyMaple", (0.55, 0.32, 0.13), 0.3, coat=0.8)
    rack = mat("AlleyRackBall", (0.1, 0.02, 0.2), 0.15, coat=1.0)

    lanes = [-2, -1, 0, 1, 2]
    for n in lanes:
        x0 = n * 6.25
        # Ball return: sculpted hood between lanes on the right of each lane, near the approach.
        rx = x0 + 3.12
        hood = rounded_box("ReturnHood", (0.78, 3.4, 0.62), panel, (rx, -66.0, 0.36), bevel=0.12, segments=2)
        rounded_box("ReturnBase", (0.86, 3.5, 0.12), dark, (rx, -66.0, 0.06), bevel=0.03)
        # Chrome track rails running back toward the pins.
        for s in (-1, 1):
            cylinder("ReturnRail", 0.035, 60.0, chrome, (rx + s * 0.22, -35.0, 0.2), rotation=(math.radians(90), 0, 0), segments=12)
        rounded_box("ReturnCover", (0.62, 58.0, 0.16), dark, (rx, -35.5, 0.1), bevel=0.04)
        # Lift housing where the ball comes up, with a glowing rim and a resting ball.
        rounded_box("ReturnLift", (0.9, 1.3, 0.95), dark, (rx, -68.3, 0.48), bevel=0.1, segments=2)
        torus("ReturnGlow", 0.33, 0.025, cyan if n % 2 == 0 else violet, location=(rx, -67.66, 0.62), rotation=(math.radians(90), 0, 0), seg=28, sides=6)
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=0.3)
        b = link("ReturnBall", bm, [rack])
        b.location = (rx, -67.62, 0.62)
        # Gold trim line along the hood.
        rounded_box("ReturnTrim", (0.8, 0.05, 0.05), gold, (rx, -64.35, 0.62), bevel=0.015, segments=2)

        # Kickback plates flanking the pin deck, beveled and padded, with a chrome edge.
        for s in (-1, 1):
            kx = x0 + s * 2.62
            rounded_box("Kickback", (0.16, 5.2, 1.25), panel, (kx, 2.6, 0.62), bevel=0.05, segments=2)
            rounded_box("KickbackPad", (0.06, 4.9, 0.9), rubber, (kx - s * 0.1, 2.6, 0.6), bevel=0.025, segments=2)
            rounded_box("KickbackEdge", (0.18, 5.24, 0.05), chrome, (kx, 2.6, 1.26), bevel=0.015, segments=2)
            cylinder("KickbackPost", 0.05, 1.3, chrome, (kx, 5.1, 0.65), segments=12)

        # Pinsetter machine behind the masking unit: dark housing, sweep bar and curtain roller.
        rounded_box("Pinsetter", (4.6, 1.6, 2.2), dark, (x0, 7.3, 1.5), bevel=0.08, segments=2)
        rounded_box("PinsetterTop", (4.8, 1.8, 0.16), panel, (x0, 7.3, 2.66), bevel=0.05)
        cylinder("SweepBar", 0.07, 4.3, chrome, (x0, 6.35, 0.55), rotation=(0, math.radians(90), 0), segments=16)
        for s in (-1, 1):
            rounded_box("SweepArm", (0.08, 0.9, 0.08), chrome, (x0 + s * 2.1, 6.8, 0.75), bevel=0.02)
        rounded_box("PinsetterLamp", (3.6, 0.06, 0.06), warm, (x0, 6.48, 2.3), bevel=0.02, segments=2)
        # Curtain panel with lane number plate above the masking unit.
        rounded_box("CurtainFrame", (5.6, 0.18, 1.2), panel, (x0, 6.05, 6.0), bevel=0.05, segments=2)
        rounded_box("CurtainTrim", (5.7, 0.08, 0.06), gold, (x0, 5.95, 5.42), bevel=0.015, segments=2)

    # Approach: beveled foul line strips, with lounge settees and ball racks along the side walls,
    # behind the bowler camera so nothing blocks the view down the lane.
    for n in lanes:
        x0 = n * 6.25
        rounded_box("FoulStrip", (4.28, 0.06, 0.012), dark, (x0, -60.0, 0.006), bevel=0.004, segments=1)
    for s_ in (-1, 1):
        for y in (-66.0, -72.5):
            x = s_ * 14.0
            rounded_box("SetteeBase", (1.6, 5.0, 0.42), dark, (x, y, 0.21), bevel=0.06, segments=2)
            rounded_box("SetteeSeat", (1.5, 4.9, 0.22), seat, (x - s_ * 0.05, y, 0.52), bevel=0.09, segments=2)
            rounded_box("SetteeBack", (0.3, 4.9, 1.1), seat, (x + s_ * 0.65, y, 1.1), bevel=0.1, segments=2)
            rounded_box("SetteeTrim", (0.06, 5.02, 0.05), gold, (x - s_ * 0.8, y, 0.44), bevel=0.015, segments=2)
        x = s_ * 14.2
        rounded_box("RackShelf", (1.2, 5.0, 0.1), maple, (x, -79.0, 0.95), bevel=0.03)
        rounded_box("RackLower", (1.2, 5.0, 0.1), maple, (x, -79.0, 0.3), bevel=0.03)
        for e in (-1, 1):
            rounded_box("RackLeg", (1.1, 0.12, 1.0), dark, (x, -79.0 + e * 2.4, 0.5), bevel=0.03)
        for i in range(4):
            for level, zz in ((0, 1.36), (1, 0.71)):
                bm = bmesh.new()
                bmesh.ops.create_uvsphere(bm, u_segments=18, v_segments=12, radius=0.36)
                b = link("RackBall", bm, [rack if (i + level) % 2 else seat])
                b.location = (x, -80.8 + i * 1.2, zz)

    # Overhead truss with spot fixtures above the lanes.
    for y in (-20.0, -48.0):
        rounded_box("TrussBeam", (33.0, 0.5, 0.5), dark, (0, y, 8.2), bevel=0.06, segments=2)
        for i in range(9):
            x = -14 + i * 3.5
            cylinder("TrussSpot", 0.28, 0.6, panel, (x, y, 7.75), rotation=(math.radians(25), 0, 0), segments=20, bevel=0.03)
            cylinder("TrussLens", 0.22, 0.04, warm, (x, y - 0.12, 7.47), rotation=(math.radians(25), 0, 0), segments=20)

    # Side wall columns with neon caps.
    for s in (-1, 1):
        for i in range(7):
            y = -4 + i * 11
            rounded_box("Column", (0.5, 0.9, 8.6), panel, (s * 15.9, -y, 4.3), bevel=0.08, segments=2)
            rounded_box("ColumnCap", (0.56, 0.96, 0.12), gold, (s * 15.9, -y, 8.0), bevel=0.03)
            rounded_box("ColumnNeon", (0.08, 0.1, 6.4), cyan if s < 0 else violet, (s * 15.6, -y, 4.3), bevel=0.02, segments=2)


def preview(path):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = False
    scene.render.resolution_x, scene.render.resolution_y = 900, 600
    scene.view_settings.view_transform = "AgX"
    world = bpy.data.worlds.new("w")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.08, 0.07, 0.14, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0
    for rot, color, strength in (((50, 0, 30), (1.0, 0.9, 0.8), 3.5), ((65, 0, -140), (0.5, 0.6, 1.0), 2.0)):
        light = bpy.data.lights.new("sun", "SUN")
        light.energy, light.color = strength, color
        o = bpy.data.objects.new("sun", light)
        o.rotation_euler = [math.radians(v) for v in rot]
        scene.collection.objects.link(o)
    cam = bpy.data.cameras.new("cam")
    camera = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(camera)
    scene.camera = camera
    return camera


def shoot(camera, eye, target, path, lens=50):
    camera.data.lens = lens
    camera.location = eye
    camera.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    sheet = next((a.split("=", 1)[1] for a in args if a.startswith("preview=")), None)
    build_pin()
    export("strike-zone-pin.glb")
    if sheet:
        preview(sheet)
        shoot(bpy.context.scene.camera, (1.6, -2.4, 1.3), (0, 0, 0.76), sheet + "_pin.png", 60)
    build_ball()
    export("strike-zone-ball.glb")
    if sheet:
        preview(sheet)
        shoot(bpy.context.scene.camera, (0.7, -1.5, 0.8), (0, 0, 0), sheet + "_ball.png", 55)
    build_alley()
    export("strike-zone-alley.glb")
    if sheet:
        preview(sheet)
        shoot(bpy.context.scene.camera, (0, -86, 9), (0, -40, 1), sheet + "_alley.png", 30)


main()
