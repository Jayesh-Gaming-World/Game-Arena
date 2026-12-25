"""Turbo Rush art: the red sports car, the traffic it dodges and the roadside scenery.

Run: blender -b -P tools/blender/build_turbo.py -- [sheet=out.png]
Models are authored with Z up and the nose pointing +Y, so in the game they drive towards -Z.
Every wheel is its own object with its origin on the hub so the game can spin it.
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "models"))
TAU = math.tau


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(7)


def mat(name, color, rough=0.45, metal=0.0, emit=None, power=1.0, coat=0.0, double=False):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = not double
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    return m


def materials():
    mat("Paint", (0.62, 0.004, 0.006), 0.26, 0.55, coat=1.0)
    mat("Glass", (0.012, 0.018, 0.03), 0.06, 0.7, coat=1.0)
    mat("Black", (0.008, 0.008, 0.01), 0.55)
    mat("Carbon", (0.018, 0.018, 0.022), 0.3, 0.4, coat=0.6)
    mat("Tire", (0.012, 0.012, 0.013), 0.85)
    mat("Rim", (0.12, 0.12, 0.14), 0.25, 0.95)
    mat("Chrome", (0.75, 0.76, 0.8), 0.12, 1.0)
    mat("Caliper", (0.7, 0.01, 0.01), 0.35, 0.3)
    mat("HeadLight", (0.55, 0.8, 1.0), 0.15, emit=(0.45, 0.72, 1.0), power=4.0)
    mat("TailLight", (0.5, 0.0, 0.0), 0.2, emit=(1.0, 0.02, 0.01), power=3.5)
    mat("Amber", (0.8, 0.3, 0.0), 0.3, emit=(1.0, 0.35, 0.02), power=2.0)
    mat("Cargo", (0.75, 0.73, 0.68), 0.5, 0.1)


def M(name):
    return bpy.data.materials[name]


def link(name, mesh, parent=None, location=None):
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    if parent:
        o.parent = parent
    if location:
        o.location = location
    return o


def finish(name, bm, mats, parent=None, location=None, smooth=True, angle=35, normals=True):
    if normals:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        mesh.materials.append(M(m))
    if smooth:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(angle))
    return link(name, mesh, parent, location)


def spline(keys, x):
    """Monotone-friendly Catmull-Rom through (x, value) keys sorted by x."""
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
    return (2 * t3 - 3 * t2 + 1) * v1 + (t3 - 2 * t2 + t) * d * m1 + (-2 * t3 + 3 * t2) * v2 + (t3 - t2) * d * m2


def catmull(points, t):
    n = len(points) - 1
    i = min(n - 1, int(t * n))
    u = t * n - i
    p0 = points[max(0, i - 1)]
    p1, p2 = points[i], points[i + 1]
    p3 = points[min(n, i + 2)]
    u2, u3 = u * u, u * u * u
    return tuple(
        0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (3 * b - a - 3 * c + d) * u3)
        for a, b, c, d in zip(p0, p1, p2, p3)
    )


# ---------------------------------------------------------------- lofted bodies

class Body:
    """A car body skinned from cross sections. keys: rows of
    (y, zbottom, wbottom, wside, zside, zbelt, wtop, ztop, zmiddle)."""

    def __init__(self, keys, arches=(), arch_radius=0.47, arch_z=0.39, flare=0.0):
        self.keys = keys
        self.arches = arches
        self.radius = arch_radius
        self.arch_z = arch_z
        self.y0 = keys[0][0]
        self.y1 = keys[-1][0]

    def params(self, y):
        return [spline([(k[0], k[i]) for k in self.keys], y) for i in range(1, 9)]

    def arch(self, y):
        z = 0.0
        for cy in self.arches:
            d = abs(y - cy)
            if d < self.radius:
                z = max(z, self.arch_z + math.sqrt(self.radius ** 2 - d * d))
        return z

    def point(self, y, t):
        """Half section: t runs 0 (bottom centre) to 1 (top centre). Returns (x, z, clamped)."""
        zb, wb, w, zs, zbelt, wt, zt, zm = self.params(y)
        if t <= 0.2:
            u = t / 0.2
            if u < 0.75:
                x, z = wb * 0.96 * (u / 0.75), zb
            else:
                k = (u - 0.75) / 0.25
                x, z = wb * (0.96 + 0.04 * k), zb + 0.05 * k
        elif t <= 0.68:
            x, z = catmull([(wb, zb + 0.05), (w * 0.985, zs - 0.06), (w * 0.955, (zs + zbelt) / 2), (w, zbelt), (wt, zt)], (t - 0.2) / 0.48)
        else:
            x, z = catmull([(wt, zt), (wt * 0.8, zt - (zt - zm) * 0.35 + 0.004), (wt * 0.45, zm + (zt - zm) * 0.12), (0.0, zm)], (t - 0.68) / 0.32)
        arch = self.arch(y)
        clamped = False
        if arch and x > wb * 0.55 and z < arch:
            z = arch
            clamped = True
        return max(0.0, x), z, clamped

    def surface(self, y, t, side, lift=0.0):
        x, z, _ = self.point(y, t)
        p = Vector((x * side, y, z))
        if lift:
            x1, z1, _ = self.point(y, min(1, t + 0.012))
            x0, z0, _ = self.point(y, max(0, t - 0.012))
            tangent = Vector(((x1 - x0) * side, 0, z1 - z0))
            xa, za, _ = self.point(min(self.y1, y + 0.02), t)
            xb, zb_, _ = self.point(max(self.y0, y - 0.02), t)
            along = Vector(((xa - xb) * side, min(self.y1, y + 0.02) - max(self.y0, y - 0.02), za - zb_))
            normal = along.cross(tangent)
            if normal.length > 1e-7:
                normal.normalize()
                outward = Vector((x * side, 0, z - 0.55))
                if normal.dot(outward) < 0:
                    normal.negate()
                p += normal * lift
            else:
                p.z += lift
        return p

    def build(self, name, parent=None, stations=96, profile=56, cap_mat="Black"):
        bm = bmesh.new()
        rings = []
        flags = []
        for s in range(stations + 1):
            y = self.y0 + (self.y1 - self.y0) * s / stations
            half = []
            for i in range(profile + 1):
                half.append(self.point(y, i / profile))
            ring = [bm.verts.new((x, y, z)) for x, z, _ in half]
            ring += [bm.verts.new((-x, y, z)) for x, z, _ in reversed(half[1:-1])]
            rings.append(ring)
            flags.append([c for _, _, c in half] + [c for _, _, c in reversed(half[1:-1])])
        n = len(rings[0])
        for s in range(stations):
            p, q = rings[s], rings[s + 1]
            for i in range(n):
                j = (i + 1) % n
                half_i = min(i, n - 1 - i)
                f = bm.faces.new((p[i], q[i], q[j], p[j]))
                under = half_i < int(profile * 0.21)
                well = flags[s][i] and flags[s][j] and half_i < int(profile * 0.3)
                f.material_index = 1 if (under or well) else 0
        for ring in (rings[0], rings[-1]):
            cap = bm.faces.new(ring)
            cap.material_index = 2
        return finish(name, bm, ["Paint", "Black", cap_mat], parent)

    def patch(self, name, material, ys, ts, lift=0.008, parent=None, sides=(1, -1), ny=14, nt=8):
        """A panel that follows the body. ts is (t_low, t_high) or a function of 0..1 along y."""
        for side in sides:
            bm = bmesh.new()
            grid = []
            for a in range(ny + 1):
                u = a / ny
                y = ys[0] + (ys[1] - ys[0]) * u
                low, high = ts(u) if callable(ts) else ts
                grid.append([bm.verts.new(self.surface(y, low + (high - low) * b / nt, side, lift)) for b in range(nt + 1)])
            for a in range(ny):
                for b in range(nt):
                    quad = (grid[a][b], grid[a + 1][b], grid[a + 1][b + 1], grid[a][b + 1])
                    if side < 0:
                        quad = quad[::-1]
                    bm.faces.new(quad)
            finish(f"{name}_{'R' if side > 0 else 'L'}", bm, [material], parent, normals=False)


def cabin(name, keys, parent=None, stations=48, roof=(-0.5, 0.2), pillar=0.055, rear_paint=None):
    """Greenhouse: keys rows of (y, half base, z base, half top, z top). Glass with a painted roof and pillars."""
    bm = bmesh.new()
    ys0, ys1 = keys[0][0], keys[-1][0]
    profile = 30
    rings = []
    for s in range(stations + 1):
        y = ys0 + (ys1 - ys0) * s / stations
        wb, zb, wt, zt = [spline([(k[0], k[i]) for k in keys], y) for i in range(1, 5)]
        zt = max(zt, zb + 0.02)
        h = zt - zb
        pts = [(wb, zb - 0.06), (wb * 0.975, zb + h * 0.18), (wt * 1.07, zb + h * 0.72), (wt * 0.9, zt - h * 0.06), (wt * 0.5, zt), (0.0, zt + 0.012)]
        half = [catmull(pts, i / profile) for i in range(profile + 1)]
        ring = [bm.verts.new((x, y, z)) for x, z in half]
        ring += [bm.verts.new((-x, y, z)) for x, z in reversed(half[:-1])]
        rings.append((y, ring))
    n = len(rings[0][1])
    for (ya, p), (yb, q) in zip(rings, rings[1:]):
        y = (ya + yb) / 2
        for i in range(n - 1):
            f = bm.faces.new((p[i], q[i], q[i + 1], p[i + 1]))
            t = min(i, n - 2 - i) / profile
            paint = (roof[0] <= y <= roof[1] and t > 0.55) or (0.56 < t < 0.56 + pillar) or t < 0.06
            if rear_paint is not None and y < rear_paint:
                paint = True
            f.material_index = 0 if paint else 1
    for _, ring in (rings[0], rings[-1]):
        f = bm.faces.new(ring)
        f.material_index = 1
    return finish(name, bm, ["Paint", "Glass"], parent, angle=45)


# ---------------------------------------------------------------- parts

def box(name, size, location, material, parent=None, bevel=0.02, rotation=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(bevel, min(size) * 0.45), segments=2, affect="EDGES", profile=0.5)
    bmesh.ops.rotate(bm, matrix=Matrix.Rotation(rotation[2], 3, "Z") @ Matrix.Rotation(rotation[1], 3, "Y") @ Matrix.Rotation(rotation[0], 3, "X"), verts=bm.verts)
    bmesh.ops.translate(bm, vec=location, verts=bm.verts)
    return finish(name, bm, [material], parent)


def revolve(bm, rings, segs, material_index, axis_x=True):
    """rings: [(x, radius)] revolved around the X axis."""
    made = []
    for x, r in rings:
        made.append([bm.verts.new((x, math.cos(TAU * i / segs) * r, math.sin(TAU * i / segs) * r)) for i in range(segs)])
    for p, q in zip(made, made[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            f = bm.faces.new((p[i], p[j], q[j], q[i]))
            f.material_index = material_index
    return made


def wheel_mesh(name, radius, width, spokes=5, segs=40, detail=True):
    """A wheel whose outer face looks along +X."""
    bm = bmesh.new()
    w = width / 2
    rim = radius * 0.72
    revolve(bm, [(-w * 0.8, rim), (-w, rim + 0.03), (-w, radius - 0.05), (-w * 0.82, radius - 0.008), (-w * 0.4, radius), (w * 0.4, radius), (w * 0.82, radius - 0.008), (w, radius - 0.05), (w, rim + 0.03), (w * 0.82, rim)], segs, 0)
    # rim lip and barrel
    revolve(bm, [(w * 0.82, rim), (w * 0.92, rim - 0.012), (w * 0.86, rim - 0.035), (w * 0.3, rim - 0.05), (-w * 0.8, rim - 0.05)], segs, 1)
    # brake disc and dark backing
    disc = revolve(bm, [(w * 0.05, rim - 0.06), (w * 0.12, rim - 0.065), (w * 0.12, 0.07)], segs, 3)
    f = bm.faces.new(revolve(bm, [(-w * 0.2, rim - 0.05)], segs, 2)[0])
    f.material_index = 2
    if detail:
        # caliper
        steps = 8
        inner, outer = rim * 0.45, rim - 0.075
        arc = []
        for s in range(steps + 1):
            a = math.radians(-35 + 70 * s / steps)
            arc.append([bm.verts.new((x, math.cos(a) * r, math.sin(a) * r)) for x, r in ((w * 0.14, inner), (w * 0.3, inner), (w * 0.3, outer), (w * 0.14, outer))])
        for p, q in zip(arc, arc[1:]):
            for i in range(4):
                face = bm.faces.new((p[i], p[(i + 1) % 4], q[(i + 1) % 4], q[i]))
                face.material_index = 4
        for end in (arc[0], arc[-1]):
            face = bm.faces.new(end)
            face.material_index = 4
    # twin spokes
    for k in range(spokes):
        base = TAU * k / spokes
        for off in (-0.13, 0.13):
            quad = []
            for r, half, x, twist in ((0.055, 0.022, w * 0.78, 0.0), (rim * 0.6, 0.018, w * 0.66, off * 0.7), (rim - 0.02, 0.028, w * 0.86, off * 1.5)):
                a = base + twist
                c, s_ = math.cos(a), math.sin(a)
                quad.append([bm.verts.new((x + dx, c * r - s_ * dy, s_ * r + c * dy)) for dx, dy in ((0.0, -half), (0.0, half), (-0.05, half), (-0.05, -half))])
            for p, q in zip(quad, quad[1:]):
                for i in range(4):
                    face = bm.faces.new((p[i], p[(i + 1) % 4], q[(i + 1) % 4], q[i]))
                    face.material_index = 1
    hub = revolve(bm, [(w * 0.7, 0.1), (w * 0.86, 0.085), (w * 0.92, 0.04)], 20, 1)
    face = bm.faces.new(hub[-1])
    face.material_index = 5
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in ("Tire", "Rim", "Black", "Chrome", "Caliper", "Chrome"):
        mesh.materials.append(M(m))
    mesh.shade_smooth()
    mesh.set_sharp_from_angle(angle=math.radians(35))
    return mesh


def wheels(prefix, parent, positions, spokes=5, segs=40, detail=True):
    """positions: (tag, x, y, radius, width)."""
    for tag, x, y, radius, width in positions:
        name = f"{prefix}Wheel_{tag}"
        mesh = wheel_mesh(name, radius, width, spokes, segs, detail)
        if x < 0:
            mesh.transform(Matrix.Scale(-1, 4, (1, 0, 0)))
            mesh.flip_normals()
        link(name, mesh, parent, (x, y, radius))


def root(name):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    return o


def tube(name, points, radius, material, parent=None, segs=8):
    bm = bmesh.new()
    rings = []
    for i, p in enumerate(points):
        p = Vector(p)
        d = (Vector(points[min(i + 1, len(points) - 1)]) - Vector(points[max(i - 1, 0)])).normalized()
        side = d.orthogonal().normalized()
        up = d.cross(side)
        r = radius[i] if isinstance(radius, list) else radius
        rings.append([bm.verts.new(p + (side * math.cos(TAU * k / segs) + up * math.sin(TAU * k / segs)) * r) for k in range(segs)])
    for a, b in zip(rings, rings[1:]):
        for k in range(segs):
            bm.faces.new((a[k], a[(k + 1) % segs], b[(k + 1) % segs], b[k]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    return finish(name, bm, [material], parent, angle=50)


# ---------------------------------------------------------------- the player's supercar

def build_supercar():
    car = root("PlayerCar")
    body = Body(
        [
            # y     zb    wb    w     zs    belt  wt    ztop  zmid
            (-2.28, 0.38, 0.78, 0.94, 0.54, 0.74, 0.86, 0.87, 0.86),
            (-2.00, 0.27, 0.88, 1.04, 0.50, 0.76, 0.91, 0.94, 0.90),
            (-1.45, 0.22, 0.92, 1.085, 0.48, 0.79, 0.90, 1.00, 0.88),
            (-0.90, 0.17, 0.92, 1.03, 0.42, 0.71, 0.84, 0.90, 0.86),
            (-0.30, 0.16, 0.88, 0.94, 0.38, 0.62, 0.79, 0.77, 0.79),
            (0.40, 0.16, 0.88, 0.95, 0.38, 0.62, 0.77, 0.76, 0.79),
            (0.95, 0.17, 0.90, 1.00, 0.40, 0.65, 0.78, 0.80, 0.75),
            (1.45, 0.18, 0.92, 1.055, 0.43, 0.70, 0.80, 0.86, 0.68),
            (1.92, 0.17, 0.89, 1.00, 0.37, 0.58, 0.74, 0.72, 0.57),
            (2.22, 0.17, 0.80, 0.90, 0.31, 0.45, 0.62, 0.53, 0.46),
            (2.38, 0.19, 0.64, 0.73, 0.27, 0.36, 0.50, 0.40, 0.37),
        ],
        arches=(-1.45, 1.45),
        arch_radius=0.41,
        arch_z=0.33,
    )
    body.build("Body", car)
    cabin("Cabin", [(-1.62, 0.56, 0.86, 0.40, 0.90), (-1.05, 0.68, 0.83, 0.46, 1.05), (-0.50, 0.75, 0.75, 0.53, 1.20), (-0.05, 0.76, 0.73, 0.54, 1.22), (0.45, 0.75, 0.73, 0.50, 1.07), (1.02, 0.66, 0.73, 0.42, 0.765)], car, roof=(-0.55, 0.02))

    wheels("Player", car, [("FL", -0.91, 1.45, 0.39, 0.31), ("FR", 0.91, 1.45, 0.39, 0.31), ("RL", -0.91, -1.45, 0.40, 0.37), ("RR", 0.91, -1.45, 0.40, 0.37)], spokes=5, segs=48)

    # headlights: swept angular LED units on the front fenders
    body.patch("LampHousing", "Black", (1.70, 2.20), lambda u: (0.575 - 0.02 * u, 0.735 - 0.035 * u), 0.008, car)
    body.patch("LampBlade", "HeadLight", (1.74, 2.17), lambda u: (0.690 - 0.075 * u, 0.718 - 0.075 * u), 0.016, car, nt=2)
    body.patch("LampDrl", "HeadLight", (2.04, 2.19), lambda u: (0.585, 0.64 - 0.02 * u), 0.017, car, nt=2)
    # side intakes and skirts
    body.patch("SideIntake", "Black", (-0.95, -0.05), lambda u: (0.36 + 0.02 * u, 0.60 - 0.17 * u), 0.007, car)
    body.patch("IntakeSlat", "Carbon", (-0.93, -0.25), lambda u: (0.45 + 0.01 * u, 0.475), 0.02, car, nt=2)
    body.patch("Skirt", "Carbon", (-0.98, 0.98), (0.19, 0.275), 0.022, car, ny=30, nt=4)
    body.patch("Crease", "Black", (-0.1, 1.0), (0.555, 0.567), 0.005, car, nt=1)
    body.patch("BeltLine", "Black", (-2.2, -1.9), (0.60, 0.62), 0.006, car, nt=1)
    # hood vents and rear deck louvres
    # sculpted hood vents: a dark recess with three crisp louvre blades, kept clear of the fender tops
    body.patch("HoodVent", "Black", (1.26, 1.74), lambda u: (0.845 + 0.02 * u, 0.905 - 0.012 * u), 0.006, car, nt=6)
    for k in range(3):
        y = 1.36 + k * 0.12
        body.patch(f"HoodBlade{k}", "Carbon", (y, y + 0.035), lambda u: (0.85 + 0.02 * u, 0.90 - 0.012 * u), 0.014, car, ny=2, nt=4)
    for k in range(5):
        y = -1.72 - k * 0.095
        body.patch(f"Louvre{k}", "Black", (y - 0.05, y), (0.80 + k * 0.012, 0.999), 0.008, car, ny=2, nt=10)
    # fuel cap
    box("FuelCap", (0.02, 0.14, 0.11), body.surface(-1.05, 0.60, -1, 0.006), "Chrome", car, 0.01)

    # rear fascia
    box("RearPanel", (1.66, 0.07, 0.30), (0, -2.29, 0.62), "Carbon", car, 0.03)
    box("LightBar", (1.56, 0.035, 0.025), (0, -2.335, 0.755), "TailLight", car, 0.008)
    for side in (-1, 1):
        box("TailHousing", (0.56, 0.04, 0.13), (side * 0.52, -2.325, 0.67), "Black", car, 0.02)
        box("TailTop", (0.48, 0.03, 0.028), (side * 0.53, -2.35, 0.71), "TailLight", car, 0.01)
        box("TailLow", (0.34, 0.03, 0.024), (side * 0.57, -2.35, 0.645), "TailLight", car, 0.01)
        box("TailTick", (0.03, 0.03, 0.09), (side * 0.775, -2.35, 0.675), "TailLight", car, 0.01)
        for k in range(3):
            box("Mesh", (0.30, 0.03, 0.016), (side * 0.60, -2.33, 0.50 + k * 0.035), "Black", car, 0.004)
    box("Badge", (0.09, 0.02, 0.06), (0, -2.33, 0.68), "Chrome", car, 0.015)
    box("Plate", (0.40, 0.02, 0.10), (0, -2.335, 0.575), "Cargo", car, 0.008)
    # diffuser, fins and exhausts
    box("Diffuser", (1.64, 0.36, 0.06), (0, -2.18, 0.30), "Carbon", car, 0.02, (math.radians(-12), 0, 0))
    for x in (-0.66, -0.4, -0.14, 0.14, 0.4, 0.66):
        box("Fin", (0.028, 0.34, 0.17), (x, -2.23, 0.31), "Black", car, 0.008, (math.radians(-10), 0, 0))
    for x in (-0.27, 0.27):
        tube("Exhaust", [(x, -2.18, 0.45), (x, -2.39, 0.45)], 0.085, "Chrome", car, 20)
        tube("ExhaustHole", [(x, -2.30, 0.45), (x, -2.393, 0.45)], 0.062, "Black", car, 20)
    # front splitter and nose intakes
    box("Splitter", (1.50, 0.34, 0.05), (0, 2.27, 0.175), "Carbon", car, 0.02)
    box("Mouth", (0.62, 0.10, 0.13), (0, 2.36, 0.27), "Black", car, 0.03)
    for side in (-1, 1):
        box("NoseIntake", (0.30, 0.10, 0.14), (side * 0.53, 2.31, 0.27), "Black", car, 0.04, (0, 0, -side * 0.35))
        box("Canard", (0.22, 0.26, 0.025), (side * 0.86, 2.13, 0.24), "Carbon", car, 0.008, (0, side * 0.12, -side * 0.3))
    # rear wing
    bm = bmesh.new()
    span, rows = 14, [(0.20, 0.0), (0.12, 0.028), (-0.04, 0.034), (-0.20, 0.02), (-0.20, 0.005), (-0.02, -0.004), (0.14, -0.012)]
    sections = []
    for i in range(span + 1):
        x = -1.02 + 2.04 * i / span
        droop = 0.035 * (abs(x) / 1.02) ** 2
        sections.append([bm.verts.new((x, -2.04 + dy, 1.235 + dz - droop)) for dy, dz in rows])
    for p, q in zip(sections, sections[1:]):
        for k in range(len(rows)):
            bm.faces.new((p[k], p[(k + 1) % len(rows)], q[(k + 1) % len(rows)], q[k]))
    bm.faces.new(sections[0])
    bm.faces.new(sections[-1])
    finish("Wing", bm, ["Carbon"], car)
    for side in (-1, 1):
        box("Endplate", (0.035, 0.46, 0.17), (side * 1.035, -2.04, 1.19), "Paint", car, 0.015)
        tube("WingStrut", [(side * 0.54, -1.82, 0.90), (side * 0.55, -1.98, 1.09), (side * 0.56, -2.04, 1.22)], 0.028, "Carbon", car)
        # mirrors
        tube("MirrorStalk", [(side * 0.74, 0.62, 0.84), (side * 0.93, 0.56, 0.93), (side * 1.02, 0.54, 0.95)], 0.022, "Carbon", car)
        box("Mirror", (0.22, 0.14, 0.11), (side * 1.09, 0.53, 0.975), "Paint", car, 0.045, (0, 0, side * 0.12))
        box("MirrorGlass", (0.17, 0.012, 0.075), (side * 1.09, 0.455, 0.975), "Chrome", car, 0.004, (0, 0, side * 0.12))
    return car


# ---------------------------------------------------------------- traffic

def lamps(car, rear_y, front_y, half, rear_z, front_z):
    for side in (-1, 1):
        box("Tail", (0.34, 0.04, 0.11), (side * half, rear_y, rear_z), "TailLight", car, 0.02)
        box("Head", (0.30, 0.04, 0.10), (side * half, front_y, front_z), "HeadLight", car, 0.02)
    box("Bumper", (half * 2.4, 0.09, 0.16), (0, rear_y + 0.02, rear_z - 0.3), "Black", car, 0.04)
    box("Plate", (0.38, 0.02, 0.11), (0, rear_y - 0.035, rear_z - 0.04), "Cargo", car, 0.006)


def traffic_wheels(tag, car, front, rear, track, radius=0.36):
    wheels(tag, car, [("FL", -track, front, radius, 0.26), ("FR", track, front, radius, 0.26), ("RL", -track, rear, radius, 0.26), ("RR", track, rear, radius, 0.26)], spokes=6, segs=24, detail=False)


def build_sedan():
    car = root("TrafficSedan")
    body = Body([(-2.2, 0.36, 0.78, 0.86, 0.52, 0.80, 0.74, 0.98, 0.97), (-1.7, 0.26, 0.86, 0.93, 0.50, 0.82, 0.80, 1.02, 1.01), (-0.6, 0.22, 0.86, 0.93, 0.48, 0.78, 0.82, 0.95, 0.95), (0.8, 0.22, 0.86, 0.93, 0.48, 0.76, 0.82, 0.93, 0.93), (1.6, 0.24, 0.86, 0.92, 0.48, 0.72, 0.76, 0.86, 0.85), (2.2, 0.30, 0.74, 0.82, 0.42, 0.60, 0.64, 0.68, 0.67)], arches=(-1.4, 1.4), arch_radius=0.43, arch_z=0.36)
    body.build("SedanBody", car, 64, 40, "Paint")
    cabin("SedanCabin", [(-1.45, 0.68, 0.98, 0.52, 1.02), (-0.95, 0.76, 0.95, 0.60, 1.38), (-0.2, 0.80, 0.91, 0.64, 1.47), (0.4, 0.79, 0.90, 0.62, 1.42), (1.15, 0.72, 0.90, 0.56, 0.95)], car, 32, roof=(-0.9, 0.35))
    traffic_wheels("Sedan", car, 1.4, -1.4, 0.80)
    lamps(car, -2.21, 2.19, 0.53, 0.80, 0.58)
    return car


def build_suv():
    car = root("TrafficSuv")
    body = Body([(-2.15, 0.42, 0.86, 0.94, 0.62, 1.02, 0.86, 1.18, 1.18), (-1.6, 0.32, 0.90, 1.00, 0.60, 1.02, 0.90, 1.18, 1.18), (0.2, 0.30, 0.90, 0.98, 0.58, 0.96, 0.90, 1.14, 1.14), (1.5, 0.32, 0.90, 0.99, 0.58, 0.94, 0.84, 1.10, 1.08), (2.15, 0.40, 0.80, 0.90, 0.54, 0.80, 0.72, 0.92, 0.90)], arches=(-1.38, 1.4), arch_radius=0.49, arch_z=0.42)
    body.build("SuvBody", car, 64, 40, "Paint")
    cabin("SuvCabin", [(-2.08, 0.78, 1.18, 0.70, 1.30), (-1.9, 0.82, 1.17, 0.70, 1.80), (-0.3, 0.84, 1.13, 0.71, 1.86), (0.45, 0.83, 1.11, 0.68, 1.78), (1.1, 0.76, 1.10, 0.64, 1.14)], car, 32, roof=(-1.9, 0.45), pillar=0.07)
    traffic_wheels("Suv", car, 1.4, -1.38, 0.84, 0.42)
    for side in (-1, 1):
        box("Rail", (0.05, 1.9, 0.05), (side * 0.56, -0.7, 1.90), "Chrome", car, 0.015)
    lamps(car, -2.17, 2.15, 0.60, 1.00, 0.78)
    return car


def build_truck():
    car = root("TrafficTruck")
    box("Cargo", (2.04, 3.5, 1.9), (0, -0.85, 1.65), "Cargo", car, 0.07)
    for x in (-0.66, -0.01, 0.0, 0.66):
        box("DoorSeam", (0.02, 0.02, 1.74), (x, -2.61, 1.65), "Black", car, 0.004)
    box("Stripe", (2.06, 3.3, 0.22), (0, -0.85, 1.35), "Paint", car, 0.01)
    box("RearStripe", (1.94, 0.02, 0.22), (0, -2.605, 1.35), "Paint", car, 0.004)
    box("Chassis", (1.5, 5.0, 0.22), (0, 0.0, 0.58), "Black", car, 0.04)
    body = Body([(1.0, 0.55, 0.86, 0.98, 0.80, 1.20, 0.94, 1.45, 1.45), (1.8, 0.50, 0.88, 0.98, 0.78, 1.18, 0.94, 1.42, 1.42), (2.45, 0.52, 0.86, 0.96, 0.74, 1.04, 0.88, 1.20, 1.18), (2.68, 0.56, 0.80, 0.90, 0.72, 0.90, 0.80, 1.00, 0.98)], arches=(1.9,), arch_radius=0.52, arch_z=0.44)
    body.build("TruckCab", car, 32, 36, "Paint")
    cabin("TruckGlass", [(0.98, 0.92, 1.43, 0.86, 2.2), (1.6, 0.93, 1.41, 0.86, 2.3), (2.05, 0.91, 1.36, 0.80, 2.2), (2.45, 0.84, 1.20, 0.74, 1.30)], car, 24, roof=(0.9, 1.8), pillar=0.1)
    traffic_wheels("Truck", car, 1.9, -1.75, 0.88, 0.44)
    for side in (-1, 1):
        box("Tail", (0.20, 0.04, 0.30), (side * 0.84, -2.62, 0.86), "TailLight", car, 0.02)
        box("Head", (0.28, 0.05, 0.14), (side * 0.6, 2.69, 0.82), "HeadLight", car, 0.02)
        box("Marker", (0.09, 0.03, 0.06), (side * 0.9, -2.62, 2.52), "Amber", car, 0.01)
        box("Flap", (0.34, 0.03, 0.34), (side * 0.86, -2.3, 0.42), "Black", car, 0.008)
    box("Bumper", (1.9, 0.12, 0.14), (0, -2.55, 0.55), "Carbon", car, 0.03)
    return car


def build_coupe():
    car = root("TrafficCoupe")
    body = Body([(-2.05, 0.34, 0.80, 0.90, 0.50, 0.74, 0.78, 0.94, 0.93), (-1.35, 0.22, 0.88, 0.98, 0.46, 0.74, 0.84, 0.96, 0.92), (-0.2, 0.19, 0.86, 0.92, 0.42, 0.68, 0.80, 0.84, 0.85), (1.3, 0.21, 0.88, 0.96, 0.44, 0.66, 0.78, 0.84, 0.76), (2.1, 0.24, 0.74, 0.82, 0.36, 0.50, 0.62, 0.58, 0.55)], arches=(-1.33, 1.33), arch_radius=0.43, arch_z=0.36)
    body.build("CoupeBody", car, 64, 40, "Paint")
    cabin("CoupeCabin", [(-1.65, 0.66, 0.94, 0.50, 0.98), (-0.85, 0.75, 0.87, 0.56, 1.24), (-0.15, 0.78, 0.82, 0.58, 1.32), (0.35, 0.76, 0.81, 0.56, 1.24), (1.05, 0.68, 0.81, 0.50, 0.86)], car, 32, roof=(-0.6, 0.15))
    traffic_wheels("Coupe", car, 1.33, -1.33, 0.82)
    box("Spoiler", (1.5, 0.2, 0.06), (0, -2.0, 0.98), "Paint", car, 0.02)
    lamps(car, -2.06, 2.09, 0.53, 0.76, 0.50)
    return car


def traffic_materials():
    """Distinct PBR paint finishes per rival; names start with Paint so the game still recolours them."""
    mat("PaintMuscle", (0.62, 0.004, 0.006), 0.2, 0.7, coat=1.0)
    mat("PaintSuv", (0.62, 0.004, 0.006), 0.42, 0.25, coat=0.7)
    mat("PaintCoupe", (0.62, 0.004, 0.006), 0.14, 0.6, coat=1.0)
    mat("LampRing", (0.7, 0.72, 0.76), 0.15, 1.0)
    mat("TailGlow", (0.45, 0.0, 0.0), 0.18, emit=(1.0, 0.015, 0.005), power=2.6)


def refinish(car, material):
    for o in [car] + list(car.children_recursive):
        if o.type != "MESH":
            continue
        for i, m in enumerate(o.data.materials):
            if m and m.name == "Paint":
                o.data.materials[i] = M(material)


def disc_y(name, center, radius, depth, material, parent, segs=24):
    """A short cylinder facing along Y (a round lamp)."""
    bm = bmesh.new()
    x, y, z = center
    a = [bm.verts.new((x + math.cos(TAU * i / segs) * radius, y - depth / 2, z + math.sin(TAU * i / segs) * radius)) for i in range(segs)]
    b = [bm.verts.new((x + math.cos(TAU * i / segs) * radius, y + depth / 2, z + math.sin(TAU * i / segs) * radius)) for i in range(segs)]
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(a[::-1])
    bm.faces.new(b)
    return finish(name, bm, [material], parent, angle=40)


def upgrade_sedan_to_muscle(car):
    """Muscle-car cues: twin racing stripes, a bonnet scoop, round quad tail lamps, twin exhausts and a lip spoiler."""
    body_stripes = [(-0.2, 0.2)]
    for x in (-0.19, 0.19):
        box("Stripe", (0.16, 1.25, 0.012), (x, 1.55, 0.905), "Carbon", car, 0.004, (math.radians(-7), 0, 0))
        box("RoofStripe", (0.16, 1.25, 0.012), (x, -0.3, 1.478), "Carbon", car, 0.004)
        box("DeckStripe", (0.16, 0.62, 0.012), (x, -1.86, 1.0), "Carbon", car, 0.004, (math.radians(4), 0, 0))
    box("ScoopBase", (0.46, 0.62, 0.05), (0, 1.45, 0.9), "Carbon", car, 0.02, (math.radians(-6), 0, 0))
    box("ScoopMouth", (0.36, 0.04, 0.07), (0, 1.15, 0.925), "Black", car, 0.01)
    # round quad tail lamps with chrome rings
    for side in (-1, 1):
        for dx in (0.42, 0.68):
            disc_y("TailRing", (side * dx, -2.2, 0.8), 0.125, 0.05, "LampRing", car)
            disc_y("TailRound", (side * dx, -2.225, 0.8), 0.095, 0.05, "TailGlow", car)
        box("Exhaust", (0.12, 0.16, 0.09), (side * 0.55, -2.24, 0.36), "Chrome", car, 0.03)
        box("SideScoop", (0.04, 0.42, 0.12), (side * 0.935, -0.55, 0.62), "Black", car, 0.015)
        box("Mirror", (0.2, 0.1, 0.08), (side * 0.98, 0.62, 1.02), "PaintMuscle", car, 0.03)
    box("LipSpoiler", (1.5, 0.16, 0.05), (0, -2.12, 1.0), "PaintMuscle", car, 0.015, (math.radians(8), 0, 0))
    box("RearValance", (1.6, 0.06, 0.12), (0, -2.22, 0.5), "Black", car, 0.02)
    refinish(car, "PaintMuscle")
    return body_stripes


def upgrade_coupe(car):
    for side in (-1, 1):
        box("TailBlade", (0.5, 0.025, 0.035), (side * 0.5, -2.075, 0.8), "TailGlow", car, 0.01)
        box("Mirror", (0.2, 0.11, 0.07), (side * 0.97, 0.6, 0.9), "PaintCoupe", car, 0.03)
        box("Sill", (0.05, 1.7, 0.07), (side * 0.93, 0.0, 0.27), "Carbon", car, 0.015)
        tube("Exhaust", [(side * 0.5, -2.05, 0.34), (side * 0.5, -2.2, 0.34)], 0.06, "Chrome", car, 16)
    box("Diffuser", (1.5, 0.25, 0.1), (0, -2.02, 0.3), "Carbon", car, 0.02)
    for x in (-0.5, -0.25, 0, 0.25, 0.5):
        box("DiffFin", (0.02, 0.24, 0.1), (x, -2.05, 0.28), "Black", car, 0.005)
    box("SpoilerLip", (1.52, 0.05, 0.05), (0, -2.09, 1.0), "Carbon", car, 0.012)
    refinish(car, "PaintCoupe")


def upgrade_suv(car):
    for side in (-1, 1):
        box("TailTall", (0.12, 0.04, 0.42), (side * 0.82, -2.17, 1.12), "TailGlow", car, 0.02)
        box("Mirror", (0.22, 0.12, 0.1), (side * 1.02, 0.75, 1.22), "PaintSuv", car, 0.035)
        box("Cladding", (0.04, 2.6, 0.12), (side * 0.99, 0.0, 0.5), "Black", car, 0.02)
        box("Step", (0.12, 2.0, 0.05), (side * 1.02, 0.0, 0.42), "Chrome", car, 0.015)
    box("SkidPlate", (1.2, 0.06, 0.16), (0, -2.19, 0.52), "Chrome", car, 0.02)
    box("RearScreen", (1.2, 0.02, 0.02), (0, -2.1, 1.36), "Black", car, 0.004)
    refinish(car, "PaintSuv")


def upgrade_truck(car):
    for x in (-0.66, -0.01, 0.66):
        box("DoorBar", (0.05, 0.05, 1.7), (x * 1.0 + 0.33, -2.63, 1.65), "Chrome", car, 0.012)
    box("RearBumper", (2.0, 0.16, 0.18), (0, -2.66, 0.55), "Chrome", car, 0.03)
    for side in (-1, 1):
        box("TailTall", (0.16, 0.04, 0.36), (side * 0.86, -2.64, 0.86), "TailGlow", car, 0.02)
        box("Mirror", (0.08, 0.16, 0.34), (side * 1.12, 2.2, 1.75), "Black", car, 0.02)
        tube("MirrorArm", [(side * 0.92, 2.2, 1.95), (side * 1.12, 2.2, 1.92)], 0.02, "Black", car, 6)
    for k in range(6):
        box("RoofMarker", (0.1, 0.03, 0.05), (-0.75 + k * 0.3, 1.02, 2.3), "Amber", car, 0.01)


# ---------------------------------------------------------------- scenery

def build_scenery():
    mat("Trunk", (0.16, 0.08, 0.035), 0.9)
    mat("Frond", (0.035, 0.13, 0.03), 0.65, double=True)
    mat("Rock", (0.15, 0.085, 0.055), 0.95)
    mat("Scrub", (0.05, 0.09, 0.02), 0.9)
    mat("Nitro", (0.02, 0.25, 0.9), 0.15, 0.6, emit=(0.02, 0.35, 1.0), power=1.6, coat=1.0)
    mat("NitroBand", (0.8, 0.9, 1.0), 0.2, 0.8, emit=(0.4, 0.8, 1.0), power=2.0)

    palm = root("Palm")
    pts, radii = [], []
    for i in range(19):
        t = i / 18
        pts.append((0.9 * t * t, 0.15 * math.sin(t * 2.6), 6.2 * t))
        radii.append((0.24 - 0.11 * t) * (1.14 if i % 2 else 0.95))
    tube("PalmTrunk", pts, radii, "Trunk", palm, 9)
    top = Vector(pts[-1])
    for k in range(11):
        a = TAU * k / 11 + random.uniform(-0.2, 0.2)
        out = Vector((math.cos(a), math.sin(a), 0))
        across = Vector((-math.sin(a), math.cos(a), 0))
        length = random.uniform(2.6, 3.5)
        rise = random.uniform(0.5, 1.5)
        bm = bmesh.new()
        spine = []
        for i in range(17):
            t = i / 16
            spine.append(top + out * (length * t) + Vector((0, 0, rise * math.sin(t * 1.9) - 1.7 * t * t * t)))
        for i in range(1, 16):
            t = i / 16
            width = 0.62 * math.sin(math.pi * min(1, t * 0.92 + 0.06)) ** 0.7
            for s in (-1, 1):
                a0 = bm.verts.new(spine[i] - out * 0.05)
                a1 = bm.verts.new(spine[i] + out * 0.11)
                tip = bm.verts.new(spine[i] + across * (s * width) + out * 0.34 + Vector((0, 0, -0.22 * width - 0.03)))
                bm.faces.new((a0, a1, tip))
        finish("PalmFrond", bm, ["Frond"], palm, smooth=False, normals=False)
        tube("PalmRib", spine, [0.045 * (1 - i / 18) for i in range(17)], "Frond", palm, 4)
    for k in range(4):
        a = TAU * k / 4
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=0.16)
        bmesh.ops.translate(bm, vec=top + Vector((math.cos(a) * 0.17, math.sin(a) * 0.17, -0.18)), verts=bm.verts)
        finish("Coconut", bm, ["Trunk"], palm)

    for index, (name, squash) in enumerate((("RockA", 0.75), ("RockB", 1.25), ("RockC", 0.55))):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=4, radius=1.0)
        for v in bm.verts:
            p = v.co.copy()
            n = noise.noise(p * 1.4 + Vector((index * 7.0, 0, 0))) * 0.55 + noise.noise(p * 3.5 + Vector((0, index * 3.0, 0))) * 0.2
            v.co = p * (1.0 + n)
            v.co.z *= squash
            v.co.z = max(v.co.z, -0.3)
        finish(name, bm, ["Rock"], None, smooth=False)

    bm = bmesh.new()
    for i in range(130):
        a, r = random.uniform(0, TAU), random.random() ** 0.5 * 0.9
        c = Vector((math.cos(a) * r, math.sin(a) * r, random.uniform(0.05, 0.75) * (1 - r * 0.5)))
        d = [Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-0.6, 1))).normalized() * 0.24 for _ in range(3)]
        bm.faces.new([bm.verts.new(c + v) for v in d])
    finish("Bush", bm, ["Scrub"], None, smooth=False, normals=False)

    nitro = root("Nitro")
    bm = bmesh.new()
    profile = [(0.02, 0.0), (0.2, 0.03), (0.24, 0.12), (0.24, 0.68), (0.19, 0.8), (0.09, 0.86), (0.08, 0.94), (0.12, 0.95), (0.12, 1.04), (0.02, 1.05)]
    rings = [[bm.verts.new((math.cos(TAU * i / 24) * r, math.sin(TAU * i / 24) * r, z)) for i in range(24)] for r, z in profile]
    for p, q in zip(rings, rings[1:]):
        for i in range(24):
            bm.faces.new((p[i], p[(i + 1) % 24], q[(i + 1) % 24], q[i]))
    finish("NitroBottle", bm, ["Nitro"], nitro)
    for z in (0.22, 0.56):
        tube("NitroRing", [(math.cos(TAU * i / 24) * 0.25, math.sin(TAU * i / 24) * 0.25, z) for i in range(25)], 0.028, "NitroBand", nitro, 6)


# ---------------------------------------------------------------- coastal highway furniture

def prism(name, profile, y0, y1, material, parent=None, caps=True):
    """Extrude a closed (x, z) profile along Y."""
    bm = bmesh.new()
    a = [bm.verts.new((x, y0, z)) for x, z in profile]
    b = [bm.verts.new((x, y1, z)) for x, z in profile]
    n = len(profile)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((a[i], a[j], b[j], b[i]))
    if caps:
        bm.faces.new(a[::-1])
        bm.faces.new(b)
    return finish(name, bm, [material], parent, angle=30)


def build_guardrail():
    """A 4 m galvanised W-beam guardrail section with its sigma post, spacer block and bolts."""
    rail = root("Guardrail")
    w = [
        (-0.045, 0.56), (-0.012, 0.585), (-0.030, 0.64), (-0.004, 0.70), (-0.034, 0.755),
        (-0.006, 0.80), (-0.040, 0.845), (0.000, 0.865),
        (0.012, 0.845), (0.030, 0.80), (0.006, 0.755), (0.036, 0.70), (0.010, 0.64), (0.030, 0.585), (0.000, 0.56),
    ]
    prism("RailBeam", w, -2.04, 2.04, "GuardSteel", rail)
    tube("RailLipTop", [(0.0, -2.04, 0.865), (0.0, 2.04, 0.865)], 0.014, "GuardSteel", rail, 6)
    post = [(0.04, 0.0), (0.16, 0.0), (0.16, 0.78), (0.04, 0.78)]
    prism("RailPost", post, -0.06, 0.06, "GuardPost", rail)
    box("RailBlock", (0.07, 0.20, 0.22), (0.035, 0.0, 0.71), "GuardPost", rail, 0.012)
    for z in (0.64, 0.78):
        tube("RailBolt", [(-0.052, 0.0, z), (-0.036, 0.0, z)], 0.018, "Chrome", rail, 8)
    box("RailReflector", (0.012, 0.10, 0.06), (-0.05, 1.3, 0.71), "Amber", rail, 0.004)
    return rail


def build_gantry():
    """A highway gantry straddling the road: lattice legs, a truss beam, a sign panel and neon sunset strips."""
    g = root("Gantry")
    span = 9.3
    top = 7.0
    for side in (-1, 1):
        x = side * span
        for dx in (-0.22, 0.22):
            tube("GantryLeg", [(x + dx, 0, 0.0), (x + dx * 0.8, 0, top)], 0.07, "GantrySteel", g, 8)
        steps = 9
        for k in range(steps):
            z0 = top * k / steps
            z1 = top * (k + 1) / steps
            s0 = 0.22 - 0.044 * k / steps
            s1 = 0.22 - 0.044 * (k + 1) / steps
            tube("GantryBrace", [(x - s0, 0, z0), (x + s1, 0, z1)], 0.028, "GantrySteel", g, 5)
            tube("GantryRung", [(x - s1, 0, z1), (x + s1, 0, z1)], 0.026, "GantrySteel", g, 5)
        box("GantryFoot", (0.8, 0.8, 0.25), (x, 0, 0.12), "Concrete", g, 0.03)
    for dy in (-0.28, 0.28):
        for z in (top - 0.05, top + 0.75):
            tube("GantryChord", [(-span - 0.3, dy, z), (span + 0.3, dy, z)], 0.06, "GantrySteel", g, 8)
    bays = 24
    for k in range(bays):
        x0 = -span + 2 * span * k / bays
        x1 = -span + 2 * span * (k + 1) / bays
        for dy in (-0.28, 0.28):
            za = top - 0.05 if k % 2 == 0 else top + 0.75
            zb = top + 0.75 if k % 2 == 0 else top - 0.05
            tube("GantryDiag", [(x0, dy, za), (x1, dy, zb)], 0.025, "GantrySteel", g, 5)
        if k % 2 == 0:
            tube("GantryCross", [(x0, -0.28, top + 0.75), (x0, 0.28, top + 0.75)], 0.022, "GantrySteel", g, 5)
            tube("GantryCross", [(x0, -0.28, top - 0.05), (x0, 0.28, top - 0.05)], 0.022, "GantrySteel", g, 5)
    # sign panel on the side facing approaching cars (game forward is -Z, which is -Y in Blender)
    box("GantrySign", (4.6, 0.08, 1.25), (0, 0.36, top + 0.35), "SignFace", g, 0.03)
    box("GantrySignTrim", (4.75, 0.05, 0.06), (0, 0.41, top + 0.93), "NeonGold", g, 0.01)
    box("GantrySignTrim", (4.75, 0.05, 0.06), (0, 0.41, top - 0.23), "NeonGold", g, 0.01)
    for k, (w_, x) in enumerate(((2.6, -0.6), (1.8, -1.0), (3.0, -0.4))):
        box("SignText", (w_, 0.02, 0.13), (x, 0.41, top + 0.68 - k * 0.32), "SignText", g, 0.01)
    box("SignArrow", (0.42, 0.02, 0.42), (1.7, 0.41, top + 0.35), "SignText", g, 0.02, (0, math.radians(45), 0))
    # neon sunset arch crowning the gantry
    arch_base = top + 0.8
    rise = 2.6
    def arch_pts(dy, lift):
        pts = []
        for k in range(41):
            a = math.pi * k / 40
            pts.append((-(span + 0.2) * math.cos(a), dy, arch_base + lift + rise * math.sin(a)))
        return pts
    tube("ArchRib", arch_pts(0.0, 0.0), 0.07, "GantrySteel", g, 8)
    tube("ArchNeon", arch_pts(-0.1, 0.03), 0.085, "NeonMagenta", g, 8)
    tube("ArchNeonGold", arch_pts(0.1, 0.03), 0.06, "NeonGold", g, 8)
    for k in range(1, 12):
        a = math.pi * k / 12
        x = -(span + 0.2) * math.cos(a)
        z = arch_base + rise * math.sin(a)
        if abs(x) < 2.5 and z < top + 1.0:
            continue
        tube("ArchHanger", [(x, 0.0, top + 0.75), (x, 0.0, max(z, top + 0.78))], 0.022, "GantrySteel", g, 5)
    tube("NeonStrip", [(-span, -0.37, top - 0.12), (span, -0.37, top - 0.12)], 0.065, "NeonMagenta", g, 8)
    tube("NeonStripGold", [(-span, -0.36, top + 0.82), (span, -0.36, top + 0.82)], 0.04, "NeonGold", g, 8)
    for side in (-1, 1):
        tube("NeonLeg", [(side * (span - 0.27), -0.05, 0.6), (side * (span - 0.22), -0.05, top - 0.1)], 0.04, "NeonMagenta", g, 6)
    return g


def coastal_materials():
    mat("GuardSteel", (0.62, 0.64, 0.68), 0.28, 0.95)
    mat("GuardPost", (0.38, 0.39, 0.42), 0.45, 0.85)
    mat("GantrySteel", (0.30, 0.31, 0.36), 0.38, 0.9)
    mat("Concrete", (0.42, 0.38, 0.36), 0.9)
    mat("SignFace", (0.01, 0.09, 0.045), 0.35, 0.2, coat=0.6)
    mat("SignText", (0.9, 0.9, 0.86), 0.4, emit=(0.9, 0.86, 0.75), power=0.6)
    mat("NeonMagenta", (1.0, 0.15, 0.65), 0.2, emit=(1.0, 0.1, 0.6), power=7.0)
    mat("NeonGold", (1.0, 0.66, 0.22), 0.2, emit=(1.0, 0.55, 0.14), power=6.0)


# ---------------------------------------------------------------- export and preview

def join_by_material():
    """Merge each root's static meshes so the game draws few objects. Wheels stay separate."""
    bpy.context.view_layer.update()
    for parent in [o for o in bpy.context.scene.collection.objects if o.type == "EMPTY"]:
        parts = [c for c in parent.children if c.type == "MESH" and "Wheel_" not in c.name]
        if len(parts) < 2:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for part in parts:
            part.select_set(True)
        bpy.context.view_layer.objects.active = parts[0]
        bpy.ops.object.join()
        parts[0].name = f"{parent.name}_Shell"


def export(filename):
    join_by_material()
    os.makedirs(ROOT, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, filename), export_format="GLB", export_apply=True, export_yup=True)


def preview(path):
    """A sunset-lit contact render of the cars, to check the shapes."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 40
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = 800, 500
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    world = bpy.data.worlds.new("sky")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.55, 0.3, 0.35, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.8
    bpy.ops.mesh.primitive_plane_add(size=60)
    bpy.context.object.data.materials.append(mat("Floor", (0.05, 0.045, 0.05), 0.6))
    for rot, color, strength in (((55, 0, 35), (1.0, 0.62, 0.3), 4.0), ((60, 0, -130), (0.6, 0.55, 1.0), 2.5)):
        light = bpy.data.lights.new("sun", "SUN")
        light.energy, light.color, light.angle = strength, color, math.radians(8)
        o = bpy.data.objects.new("sun", light)
        o.rotation_euler = [math.radians(v) for v in rot]
        scene.collection.objects.link(o)
    cam = bpy.data.cameras.new("cam")
    cam.lens = 55
    camera = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(camera)
    scene.camera = camera
    for tag, eye in (("front", (5.0, 6.2, 2.4)), ("rear", (-3.6, -6.6, 2.7)), ("side", (8.6, 0.2, 1.3)), ("chase", (0, -8.2, 3.4))):
        camera.location = eye
        camera.rotation_euler = (Vector((0, 0, 0.6)) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = f"{path}_{tag}.png"
        bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    sheet = next((a.split("=", 1)[1] for a in args if a.startswith("sheet=")), None)
    only = next((a.split("=", 1)[1] for a in args if a.startswith("only=")), None)

    if only in (None, "car"):
        clear()
        materials()
        build_supercar()
        export("turbo-car.glb")
        if sheet:
            preview(sheet)
    if only in (None, "traffic"):
        clear()
        materials()
        traffic_materials()
        cars = [build_sedan(), build_suv(), build_truck(), build_coupe()]
        upgrade_sedan_to_muscle(cars[0])
        upgrade_suv(cars[1])
        upgrade_truck(cars[2])
        upgrade_coupe(cars[3])
        export("turbo-traffic.glb")
        if sheet:
            for i, car in enumerate(cars):
                car.location.x = (i - 1.5) * 2.6
            scene_cam_scale = 1
            preview(sheet + "_traffic")
    if only in (None, "scenery"):
        clear()
        materials()
        coastal_materials()
        build_scenery()
        build_guardrail()
        build_gantry()
        export("turbo-scenery.glb")


main()
