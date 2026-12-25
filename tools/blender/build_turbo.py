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

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import turbo_textures as tx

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
    mat("RimFace", (0.58, 0.6, 0.66), 0.2, 1.0)
    mat("Rotor", (0.32, 0.31, 0.3), 0.32, 0.95)
    mat("CarGlass", (0.03, 0.05, 0.085), 0.02, 0.4, coat=1.0)
    glass = M("CarGlass")
    glass.node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 0.62
    glass.surface_render_method = "BLENDED"
    mat("Leather", (0.085, 0.022, 0.012), 0.5)
    mat("SeatStitch", (0.6, 0.28, 0.1), 0.6)
    mat("Screen", (0.02, 0.1, 0.16), 0.2, emit=(0.15, 0.65, 1.0), power=2.2)
    mat("Plate", (0.8, 0.8, 0.78), 0.3, 0.1)
    carbon = tx.carbon_maps()
    tx.apply("Carbon", 0.2, albedo=carbon[0], normal=carbon[1], rough=carbon[2])
    steel = tx.brushed_maps("rotor", 0.34, 0.14, 71)
    tx.apply("Rotor", 0.25, normal=steel[0], rough=steel[1], normal_strength=0.6)
    tx.apply("Plate", albedo=tx.plate())
    mat("PlateRival", (0.8, 0.7, 0.3), 0.3, 0.1)
    tx.apply("PlateRival", albedo=tx.plate("SUN 108", "plate_rival"))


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


def cabin(name, keys, parent=None, stations=48, roof=(-0.5, 0.2), pillar=0.055, rear_paint=None, glass="Glass"):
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
    return finish(name, bm, ["Paint", glass], parent, angle=45)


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
    rim = radius * 0.75

    def block(x0, x1, r0, r1, a, half, material):
        c, s_ = math.cos(a), math.sin(a)
        v = [bm.verts.new((x, c * r - s_ * dy, s_ * r + c * dy)) for x in (x0, x1) for r, dy in ((r0, -half), (r1, -half), (r1, half), (r0, half))]
        for quad in ((0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)):
            bm.faces.new([v[i] for i in quad]).material_index = material

    # tyre with rounded shoulders and four circumferential grooves
    profile = [(-w * 0.8, rim), (-w, rim + 0.025), (-w * 1.03, (radius + rim) / 2), (-w, radius - 0.04), (-w * 0.86, radius - 0.008), (-w * 0.7, radius)]
    for g in (-0.45, -0.15, 0.15, 0.45):
        profile += [(w * (g - 0.05), radius), (w * (g - 0.035), radius - 0.014), (w * (g + 0.035), radius - 0.014), (w * (g + 0.05), radius)]
    profile += [(w * 0.7, radius), (w * 0.86, radius - 0.008), (w, radius - 0.04), (w * 1.03, (radius + rim) / 2), (w, rim + 0.025), (w * 0.82, rim)]
    revolve(bm, profile, segs, 0)
    # raised sidewall ring
    revolve(bm, [(w * 1.03, radius * 0.9), (w * 1.05, radius * 0.885), (w * 1.03, radius * 0.87)], segs, 0)
    # polished rim lip and dark barrel
    revolve(bm, [(w * 0.82, rim), (w * 0.98, rim - 0.008), (w * 0.97, rim - 0.026), (w * 0.84, rim - 0.032)], segs, 6)
    revolve(bm, [(w * 0.84, rim - 0.032), (w * 0.3, rim - 0.042), (-w * 0.8, rim - 0.042)], segs, 1)
    # slotted brake rotor in front of a dark backing
    revolve(bm, [(-w * 0.02, rim - 0.055), (w * 0.14, rim - 0.055), (w * 0.14, rim * 0.42)], segs, 3)
    revolve(bm, [(w * 0.14, rim * 0.42), (w * 0.3, rim * 0.36), (w * 0.3, 0.06)], segs, 1)
    back = revolve(bm, [(-w * 0.2, rim - 0.042)], segs, 2)[0]
    bm.faces.new(back).material_index = 2
    if detail:
        for k in range(18):
            a = TAU * k / 18
            block(w * 0.14, w * 0.155, rim * 0.56, rim - 0.075, a, 0.005, 2)
            block(w * 0.14, w * 0.156, rim * 0.6, rim * 0.6 + 0.014, a + TAU / 36, 0.007, 2)
        # caliper wrapping the rotor, rear upper quadrant
        steps = 10
        inner, outer = rim * 0.55, rim - 0.048
        arc = []
        for i in range(steps + 1):
            a = math.radians(128 + 74 * i / steps)
            arc.append([bm.verts.new((x, math.cos(a) * r, math.sin(a) * r)) for x, r in ((w * 0.12, inner), (w * 0.44, inner + 0.012), (w * 0.44, outer - 0.012), (w * 0.12, outer))])
        for p, q in zip(arc, arc[1:]):
            for i in range(4):
                bm.faces.new((p[i], p[(i + 1) % 4], q[(i + 1) % 4], q[i])).material_index = 4
        for end in (arc[0], arc[-1]):
            bm.faces.new(end).material_index = 4
    # five split spokes, machined faces over gloss dark sides
    for k in range(spokes):
        base = TAU * k / spokes
        for off in (-1, 1):
            quad = []
            for r, half, x, twist in ((0.07, 0.02, w * 0.72, 0.05), (rim * 0.5, 0.015, w * 0.62, 0.1), (rim * 0.76, 0.015, w * 0.76, 0.19), (rim - 0.02, 0.022, w * 0.94, 0.25)):
                a = base + twist * off
                c, s_ = math.cos(a), math.sin(a)
                quad.append([bm.verts.new((x + dx, c * r - s_ * dy, s_ * r + c * dy)) for dx, dy in ((0.0, -half), (0.0, half), (-0.045, half * 1.4), (-0.045, -half * 1.4))])
            for p, q in zip(quad, quad[1:]):
                for i in range(4):
                    bm.faces.new((p[i], p[(i + 1) % 4], q[(i + 1) % 4], q[i])).material_index = 6 if i == 0 else 1
    hub = revolve(bm, [(w * 0.62, 0.105), (w * 0.82, 0.092), (w * 0.86, 0.05)], 24, 1)
    bm.faces.new(hub[-1]).material_index = 1
    nut = revolve(bm, [(w * 0.86, 0.036), (w * 0.99, 0.03), (w * 1.0, 0.012)], 6, 4)
    bm.faces.new(nut[-1]).material_index = 4
    if detail:
        for k in range(5):
            a = TAU * (k + 0.5) / 5
            block(w * 0.84, w * 0.92, 0.062, 0.08, a, 0.009, 3)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for m in ("Tire", "Rim", "Black", "Rotor", "Caliper", "Chrome", "RimFace"):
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
        arch_radius=0.465,
        arch_z=0.36,
    )
    body.build("Body", car, 176, 72)
    cabin("Cabin", [(-1.62, 0.56, 0.86, 0.40, 0.90), (-1.05, 0.68, 0.83, 0.46, 1.05), (-0.50, 0.75, 0.75, 0.53, 1.20), (-0.05, 0.76, 0.73, 0.54, 1.22), (0.45, 0.75, 0.73, 0.50, 1.07), (1.02, 0.66, 0.73, 0.42, 0.765)], car, 72, roof=(-0.55, 0.02), glass="CarGlass")
    interior(car)
    supercar_details(car, body)

    wheels("Player", car, [("FL", -0.91, 1.45, 0.425, 0.32), ("FR", 0.91, 1.45, 0.425, 0.32), ("RL", -0.91, -1.45, 0.44, 0.39), ("RR", 0.91, -1.45, 0.44, 0.39)], spokes=5, segs=64)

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
    box("LightBar", (1.62, 0.035, 0.028), (0, -2.335, 0.768), "TailLight", car, 0.01)
    for side in (-1, 1):
        box("TailHousing", (0.58, 0.04, 0.15), (side * 0.52, -2.322, 0.665), "Black", car, 0.025)
        tube("TailY", [(side * 0.80, -2.35, 0.72), (side * 0.56, -2.355, 0.70), (side * 0.30, -2.352, 0.70)], 0.014, "TailLight", car, 10)
        tube("TailY2", [(side * 0.56, -2.355, 0.70), (side * 0.66, -2.355, 0.645), (side * 0.78, -2.35, 0.645)], 0.012, "TailLight", car, 10)
        for k in range(4):
            box("Mesh", (0.34, 0.035, 0.012), (side * 0.60, -2.33, 0.47 + k * 0.032), "Black", car, 0.003)
        box("MeshFrame", (0.40, 0.02, 0.16), (side * 0.60, -2.315, 0.52), "Black", car, 0.01)
    box("Badge", (0.09, 0.02, 0.06), (0, -2.33, 0.68), "Chrome", car, 0.015)
    decal("RearPlate", (0, -2.342, 0.575), 0.40, 0.10, "Plate", car)
    # diffuser, fins and exhausts
    box("Diffuser", (1.64, 0.36, 0.06), (0, -2.18, 0.30), "Carbon", car, 0.02, (math.radians(-12), 0, 0))
    for x in (-0.66, -0.4, -0.14, 0.14, 0.4, 0.66):
        box("Fin", (0.028, 0.34, 0.17), (x, -2.23, 0.31), "Black", car, 0.008, (math.radians(-10), 0, 0))
    for x in (-0.36, -0.19, 0.19, 0.36):
        tube("Exhaust", [(x, -2.18, 0.445), (x, -2.40, 0.445)], 0.074, "Chrome", car, 24)
        tube("ExhaustLip", [(x, -2.385, 0.445), (x, -2.408, 0.445)], 0.078, "RimFace", car, 24)
        tube("ExhaustHole", [(x, -2.30, 0.445), (x, -2.411, 0.445)], 0.056, "Black", car, 24)
    # front splitter and nose intakes
    box("Splitter", (1.72, 0.40, 0.045), (0, 2.27, 0.175), "Carbon", car, 0.02)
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
    box("BrakeThird", (0.34, 0.02, 0.014), (0, -2.245, 1.232), "TailLight", car, 0.004)
    for side in (-1, 1):
        box("Endplate", (0.03, 0.50, 0.19), (side * 1.035, -2.04, 1.185), "Carbon", car, 0.012)
        box("EndTip", (0.036, 0.50, 0.035), (side * 1.038, -2.04, 1.285), "Paint", car, 0.012)
        tube("WingStrut", [(side * 0.50, -1.70, 0.90), (side * 0.51, -1.80, 1.16), (side * 0.52, -1.92, 1.30), (side * 0.52, -2.03, 1.27)], 0.026, "Carbon", car)
        # mirrors
        tube("MirrorStalk", [(side * 0.74, 0.62, 0.84), (side * 0.93, 0.56, 0.93), (side * 1.02, 0.54, 0.95)], 0.022, "Carbon", car)
        box("Mirror", (0.22, 0.14, 0.11), (side * 1.09, 0.53, 0.975), "Paint", car, 0.045, (0, 0, side * 0.12))
        box("MirrorGlass", (0.17, 0.012, 0.075), (side * 1.09, 0.455, 0.975), "Chrome", car, 0.004, (0, 0, side * 0.12))
    return car


def decal(name, center, width, height, material, parent):
    """A quad facing back (-Y) with its own 0..1 UVs."""
    x, y, z = center
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    v = [bm.verts.new((x + dx * width / 2, y, z + dz * height / 2)) for dx, dz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    face = bm.faces.new(v)
    for loop, co in zip(face.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
        loop[uv].uv = co
    return finish(name, bm, [material], parent, smooth=False, normals=False)


def interior(car):
    """A visible cockpit behind the tinted glass: bucket seats, dash, wheel and digital cluster."""
    for side in (-1, 1):
        box("SeatBack", (0.34, 0.12, 0.34), (side * 0.27, -0.42, 0.90), "Leather", car, 0.07, (math.radians(14), 0, 0))
        box("HeadRest", (0.19, 0.09, 0.14), (side * 0.27, -0.50, 1.08), "Leather", car, 0.04, (math.radians(10), 0, 0))
        box("SeatStripe", (0.05, 0.02, 0.28), (side * 0.27, -0.355, 0.91), "SeatStitch", car, 0.008, (math.radians(14), 0, 0))
        for dx in (-0.15, 0.15):
            box("Bolster", (0.06, 0.18, 0.28), (side * 0.27 + dx, -0.37, 0.86), "Leather", car, 0.028, (math.radians(14), 0, 0))
    box("Dash", (1.08, 0.30, 0.09), (0, 0.55, 0.80), "Black", car, 0.035)
    box("Cluster", (0.24, 0.02, 0.07), (-0.28, 0.42, 0.875), "Screen", car, 0.008, (math.radians(-12), 0, 0))
    box("Infotainment", (0.20, 0.02, 0.09), (0.04, 0.43, 0.875), "Screen", car, 0.008, (math.radians(-12), 0, 0))
    ring = [(-0.28 + 0.14 * math.cos(TAU * i / 24), 0.33 - 0.035 * math.sin(TAU * i / 24), 0.88 + 0.11 * math.sin(TAU * i / 24)) for i in range(25)]
    tube("SteeringWheel", ring, 0.02, "Black", car, 8)
    box("Console", (0.16, 0.8, 0.14), (0, 0.0, 0.78), "Carbon", car, 0.03)


def supercar_details(car, body):
    """Shut lines, flared arches, roof fin and aero that read from the chase camera."""
    for side in (-1, 1):
        for y0, y1 in ((-0.98, -0.94), (0.82, 0.86)):
            body.patch(f"DoorLine{y0}", "Black", (y0, y1), (0.30, 0.66), 0.004, car, sides=(side,), ny=2, nt=14)
        body.patch("DoorHandle", "Carbon", (-0.72, -0.48), (0.605, 0.635), 0.012, car, sides=(side,), ny=6, nt=2)
        body.patch("HoodLine", "Black", (0.95, 2.14), lambda u: (0.775 - 0.03 * u, 0.781 - 0.03 * u), 0.004, car, sides=(side,), ny=30, nt=1)
        body.patch("Shoulder", "Carbon", (-2.24, -1.82), (0.50, 0.56), 0.012, car, sides=(side,), ny=8, nt=2)
        for cy, r in ((-1.45, 0.475), (1.45, 0.462)):
            x = body.params(cy)[2]
            pts = []
            for i in range(21):
                a = math.radians(8 + 164 * i / 20)
                y = cy + r * math.cos(a)
                px = body.point(y, 0.34)[0]
                pts.append((side * (max(px, x * 0.96) + 0.004), y, 0.36 + r * math.sin(a)))
            tube("ArchTrim", pts, 0.017, "Carbon", car, 8)
        box("SplitterTip", (0.04, 0.3, 0.09), (side * 0.87, 2.24, 0.21), "Carbon", car, 0.012)
        box("DiffSide", (0.05, 0.42, 0.2), (side * 0.82, -2.18, 0.33), "Carbon", car, 0.015)
    body.patch("CentreStripe", "Carbon", (1.0, 2.30), (0.945, 0.999), 0.006, car, ny=40, nt=4)
    box("SharkFin", (0.022, 0.30, 0.085), (0, -0.62, 1.215), "Carbon", car, 0.008, (math.radians(-8), 0, 0))


# ---------------------------------------------------------------- traffic

def lamps(car, rear_y, front_y, half, rear_z, front_z):
    for side in (-1, 1):
        box("Tail", (0.34, 0.04, 0.11), (side * half, rear_y, rear_z), "TailLight", car, 0.02)
        box("Head", (0.30, 0.04, 0.10), (side * half, front_y, front_z), "HeadLight", car, 0.02)
    box("Bumper", (half * 2.4, 0.09, 0.16), (0, rear_y + 0.02, rear_z - 0.3), "Black", car, 0.04)
    box("Plate", (0.38, 0.02, 0.11), (0, rear_y - 0.035, rear_z - 0.04), "Cargo", car, 0.006)


def traffic_wheels(tag, car, front, rear, track, radius=0.36):
    wheels(tag, car, [("FL", -track, front, radius, 0.26), ("FR", track, front, radius, 0.26), ("RL", -track, rear, radius, 0.26), ("RR", track, rear, radius, 0.26)], spokes=6, segs=24, detail=False)


def traffic_details(tag, car, body, front, rear, arch, grille_z, rear_z, grille_w=0.9):
    """Shut lines, handles, arch trim, grille, sills and a rear plate shared by the rivals."""
    for side in (-1, 1):
        for y in (-0.62, 0.22, 1.0):
            body.patch(f"{tag}Door", "Black", (y, y + 0.022), (0.27, 0.57), 0.004, car, sides=(side,), ny=2, nt=12)
        for y in (-0.5, 0.34):
            body.patch(f"{tag}Handle", "Chrome", (y, y + 0.17), (0.505, 0.53), 0.012, car, sides=(side,), ny=4, nt=2)
        body.patch(f"{tag}Belt", "Chrome", (rear + 0.55, front - 0.4), (0.60, 0.615), 0.008, car, sides=(side,), ny=30, nt=1)
        body.patch(f"{tag}Sill", "Carbon", (rear + 0.48, front - 0.48), (0.205, 0.27), 0.016, car, sides=(side,), ny=16, nt=3)
        for cy in (rear, front):
            pts = []
            for i in range(17):
                a = math.radians(10 + 160 * i / 16)
                y = cy + (arch[0] + 0.012) * math.cos(a)
                pts.append((side * (body.point(y, 0.36)[0] + 0.006), y, arch[1] + (arch[0] + 0.012) * math.sin(a)))
            tube(f"{tag}ArchTrim", pts, 0.024, "Black", car, 8)
    nose = body.y1
    box(f"{tag}Grille", (grille_w, 0.05, 0.18), (0, nose + 0.005, grille_z), "Black", car, 0.02)
    for k in range(4):
        box(f"{tag}Slat", (grille_w - 0.06, 0.02, 0.012), (0, nose + 0.034, grille_z - 0.06 + k * 0.04), "Chrome", car, 0.003)
    decal(f"{tag}RearPlate", (0, body.y0 - 0.052, rear_z), 0.42, 0.11, "PlateRival", car)
    box(f"{tag}PlateBack", (0.48, 0.05, 0.15), (0, body.y0 - 0.02, rear_z), "Black", car, 0.01)


def build_sedan():
    car = root("TrafficSedan")
    body = Body([(-2.2, 0.36, 0.78, 0.86, 0.52, 0.80, 0.74, 0.98, 0.97), (-1.7, 0.26, 0.86, 0.93, 0.50, 0.82, 0.80, 1.02, 1.01), (-0.6, 0.22, 0.86, 0.93, 0.48, 0.78, 0.82, 0.95, 0.95), (0.8, 0.22, 0.86, 0.93, 0.48, 0.76, 0.82, 0.93, 0.93), (1.6, 0.24, 0.86, 0.92, 0.48, 0.72, 0.76, 0.86, 0.85), (2.2, 0.30, 0.74, 0.82, 0.42, 0.60, 0.64, 0.68, 0.67)], arches=(-1.4, 1.4), arch_radius=0.43, arch_z=0.36)
    body.build("SedanBody", car, 84, 44, "Paint")
    traffic_details("Sedan", car, body, 1.4, -1.4, (0.43, 0.36), 0.52, 0.62, 1.0)
    cabin("SedanCabin", [(-1.45, 0.68, 0.98, 0.52, 1.02), (-0.95, 0.76, 0.95, 0.60, 1.38), (-0.2, 0.80, 0.91, 0.64, 1.47), (0.4, 0.79, 0.90, 0.62, 1.42), (1.15, 0.72, 0.90, 0.56, 0.95)], car, 32, roof=(-0.9, 0.35))
    traffic_wheels("Sedan", car, 1.4, -1.4, 0.80)
    lamps(car, -2.21, 2.19, 0.53, 0.80, 0.58)
    return car


def build_suv():
    car = root("TrafficSuv")
    body = Body([(-2.15, 0.42, 0.86, 0.94, 0.62, 1.02, 0.86, 1.18, 1.18), (-1.6, 0.32, 0.90, 1.00, 0.60, 1.02, 0.90, 1.18, 1.18), (0.2, 0.30, 0.90, 0.98, 0.58, 0.96, 0.90, 1.14, 1.14), (1.5, 0.32, 0.90, 0.99, 0.58, 0.94, 0.84, 1.10, 1.08), (2.15, 0.40, 0.80, 0.90, 0.54, 0.80, 0.72, 0.92, 0.90)], arches=(-1.38, 1.4), arch_radius=0.49, arch_z=0.42)
    body.build("SuvBody", car, 84, 44, "Paint")
    traffic_details("Suv", car, body, 1.4, -1.38, (0.49, 0.42), 0.68, 0.80, 1.05)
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
    body.build("TruckCab", car, 64, 48, "Paint")
    box("TruckGrille", (1.2, 0.05, 0.34), (0, 2.69, 0.74), "Black", car, 0.03)
    for k in range(6):
        box("TruckSlat", (1.12, 0.02, 0.018), (0, 2.72, 0.60 + k * 0.056), "Chrome", car, 0.004)
    decal("TruckRearPlate", (0, -2.745, 0.55), 0.42, 0.11, "PlateRival", car)
    for side in (-1, 1):
        box("SideGuard", (0.04, 2.2, 0.06), (side * 0.99, -0.45, 0.50), "Chrome", car, 0.012)
        box("CargoEdge", (0.06, 3.5, 0.07), (side * 1.01, -0.85, 2.59), "Chrome", car, 0.012)
        box("CargoSill", (0.06, 3.5, 0.09), (side * 1.01, -0.85, 0.72), "Chrome", car, 0.012)
        for k in range(8):
            box("CargoRib", (0.025, 0.03, 1.8), (side * 1.025, -2.4 + k * 0.44, 1.65), "Cargo", car, 0.006)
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
    body.build("CoupeBody", car, 84, 44, "Paint")
    traffic_details("Coupe", car, body, 1.33, -1.33, (0.43, 0.36), 0.40, 0.56, 0.7)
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
    mat("FrondTip", (0.09, 0.2, 0.035), 0.55, double=True)
    mat("FrondDry", (0.2, 0.11, 0.025), 0.8, double=True)
    mat("Leaf", (0.07, 0.14, 0.03), 0.6, double=True)
    bark = tx.bark_maps()
    tx.apply("Trunk", 0.9, albedo=bark[0], normal=bark[1])
    rock = tx.rock_maps()
    tx.apply("Rock", 1.6, albedo=rock[0], normal=rock[1])
    mat("Scrub", (0.05, 0.09, 0.02), 0.9)
    mat("Nitro", (0.02, 0.25, 0.9), 0.15, 0.6, emit=(0.02, 0.35, 1.0), power=1.6, coat=1.0)
    mat("NitroBand", (0.8, 0.9, 1.0), 0.2, 0.8, emit=(0.4, 0.8, 1.0), power=2.0)

    palm = root("Palm")
    pts, radii = [], []
    for i in range(41):
        t = i / 40
        pts.append((0.9 * t * t, 0.15 * math.sin(t * 2.6), 6.2 * t))
        radii.append((0.23 - 0.11 * t + 0.09 * max(0, 0.12 - t) / 0.12) * (1.13 if i % 2 else 0.94))
    tube("PalmTrunk", pts, radii, "Trunk", palm, 14)
    top = Vector(pts[-1])

    def frond(a, length, rise, fall, material, width):
        out = Vector((math.cos(a), math.sin(a), 0))
        across = Vector((-math.sin(a), math.cos(a), 0))
        spine = [top + out * (length * t) + Vector((0, 0, rise * math.sin(t * 1.9) - fall * t * t * t)) for t in (i / 24 for i in range(25))]
        bm = bmesh.new()
        count = 34
        for i in range(1, count):
            t = i / count
            j = min(23, int(t * 24))
            at = spine[j].lerp(spine[j + 1], t * 24 - j)
            along = (spine[j + 1] - spine[j]).normalized()
            reach = width * math.sin(math.pi * min(1, t * 0.9 + 0.08)) ** 0.6
            for side in (-1, 1):
                direction = (across * side + along * (0.55 + t * 0.6) + Vector((0, 0, -0.35 - random.random() * 0.25))).normalized()
                mid = at + direction * reach * 0.55 + Vector((0, 0, 0.06))
                tip = at + direction * reach + Vector((0, 0, -0.1 * reach))
                v0, v1 = bm.verts.new(at - along * 0.045), bm.verts.new(at + along * 0.045)
                m0, m1 = bm.verts.new(mid - along * 0.035), bm.verts.new(mid + along * 0.035)
                v2 = bm.verts.new(tip)
                bm.faces.new((v0, v1, m1, m0))
                bm.faces.new((m0, m1, v2))
        finish("PalmFrond", bm, [material], palm, smooth=False, normals=False)
        tube("PalmRib", spine, [0.04 * (1 - i / 27) for i in range(25)], material, palm, 5)

    for k in range(12):
        frond(TAU * k / 12 + random.uniform(-0.15, 0.15), random.uniform(2.7, 3.5), random.uniform(0.5, 1.4), 1.8, "Frond", 0.82)
    for k in range(7):
        frond(TAU * k / 7 + 0.3 + random.uniform(-0.2, 0.2), random.uniform(1.8, 2.5), random.uniform(1.2, 1.9), 0.9, "FrondTip", 0.62)
    for k in range(5):
        frond(TAU * k / 5 + 0.7, random.uniform(1.5, 2.0), 0.1, 2.0, "FrondDry", 0.4)
    for k in range(7):
        a = TAU * k / 7
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=3, radius=0.15)
        bmesh.ops.translate(bm, vec=top + Vector((math.cos(a) * 0.19, math.sin(a) * 0.19, -0.2 - 0.07 * (k % 2))), verts=bm.verts)
        finish("Coconut", bm, ["Trunk"], palm)

    for index, (name, squash) in enumerate((("RockA", 0.75), ("RockB", 1.25), ("RockC", 0.55))):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=5, radius=1.0)
        for v in bm.verts:
            p = v.co.copy()
            n = noise.noise(p * 1.3 + Vector((index * 7.0, 0, 0))) * 0.55 + noise.noise(p * 3.1 + Vector((0, index * 3.0, 0))) * 0.22
            n += (abs(noise.noise(p * 2.0 + Vector((0, 0, index)))) - 0.25) * -0.25 + noise.noise(p * 9.0) * 0.05
            v.co = p * (1.0 + n)
            v.co.z *= squash
            v.co.z = max(v.co.z, -0.3)
        finish(name, bm, ["Rock"], None, angle=38)

    bm = bmesh.new()
    for i in range(620):
        a, r = random.uniform(0, TAU), random.random() ** 0.5 * 0.85
        c = Vector((math.cos(a) * r, math.sin(a) * r, random.uniform(0.05, 0.8) * (1 - r * r * 0.6)))
        axis = Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-0.2, 1))).normalized()
        side = axis.orthogonal().normalized()
        size = random.uniform(0.09, 0.16)
        v = [bm.verts.new(c - axis * size), bm.verts.new(c + side * size * 0.45), bm.verts.new(c + axis * size), bm.verts.new(c - side * size * 0.45)]
        bm.faces.new(v).material_index = 0 if c.z < 0.36 else 1
    finish("Bush", bm, ["Scrub", "Leaf"], None, smooth=False, normals=False)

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
    box("GantrySign", (6.0, 0.08, 1.6), (0, -0.40, top + 0.35), "SignFace", g, 0.03)
    box("GantrySignTrim", (6.14, 0.05, 0.06), (0, -0.45, top + 1.18), "NeonGold", g, 0.01)
    box("GantrySignTrim", (6.14, 0.05, 0.06), (0, -0.45, top - 0.48), "NeonGold", g, 0.01)
    decal("GantryLeds", (0, -0.446, top + 0.35), 5.84, 1.46, "LedSign", g)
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


def build_lamp():
    """A tapered highway light with a curved arm and an LED head over the road (+X)."""
    lamp = root("StreetLamp")
    pts = [(0, 0, 0), (0, 0, 2.0), (0, 0, 4.4), (0.08, 0, 5.15), (0.32, 0, 5.55), (0.75, 0, 5.72), (1.35, 0, 5.7)]
    tube("LampPole", pts, [0.11, 0.09, 0.072, 0.066, 0.058, 0.05, 0.045], "GuardPost", lamp, 12)
    tube("LampCollar", [(0, 0, 0.0), (0, 0, 0.35)], 0.17, "Concrete", lamp, 14)
    tube("LampBand", [(0, 0, 4.38), (0, 0, 4.5)], 0.092, "GuardSteel", lamp, 12)
    box("LampHead", (0.56, 0.22, 0.1), (1.52, 0, 5.68), "GantrySteel", lamp, 0.045)
    box("LampLed", (0.42, 0.16, 0.025), (1.53, 0, 5.622), "LampLed", lamp, 0.008)
    return lamp


def coastal_materials():
    mat("LampLed", (1.0, 0.8, 0.5), 0.2, emit=(1.0, 0.68, 0.3), power=9.0)
    mat("LedSign", (0.01, 0.01, 0.01), 0.35, emit=(1.0, 1.0, 1.0), power=2.4)
    mat("GuardSteel", (0.62, 0.64, 0.68), 0.28, 0.95)
    mat("GuardPost", (0.38, 0.39, 0.42), 0.45, 0.85)
    mat("GantrySteel", (0.30, 0.31, 0.36), 0.38, 0.9)
    mat("Concrete", (0.42, 0.38, 0.36), 0.9)
    mat("SignFace", (0.01, 0.09, 0.045), 0.35, 0.2, coat=0.6)
    mat("SignText", (0.9, 0.9, 0.86), 0.4, emit=(0.9, 0.86, 0.75), power=0.6)
    mat("NeonMagenta", (1.0, 0.15, 0.65), 0.2, emit=(1.0, 0.1, 0.6), power=7.0)
    mat("NeonGold", (1.0, 0.66, 0.22), 0.2, emit=(1.0, 0.55, 0.14), power=6.0)
    sign = tx.led_sign()
    tx.apply("LedSign", albedo=sign, emit=sign)
    galv = tx.brushed_maps("galv", 0.34, 0.16, 81)
    tx.apply("GuardSteel", 0.7, normal=galv[0], rough=galv[1], normal_strength=0.5)
    post = tx.brushed_maps("post", 0.5, 0.14, 91)
    tx.apply("GuardPost", 0.5, normal=post[0], rough=post[1], normal_strength=0.5)
    tx.apply("GantrySteel", 0.6, normal=galv[0], rough=galv[1], normal_strength=0.4)
    concrete = tx.concrete_maps()
    tx.apply("Concrete", 1.2, albedo=concrete[0], normal=concrete[1])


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
    tx.project_uvs()
    os.makedirs(ROOT, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, filename), export_format="GLB", export_apply=True, export_yup=True)


def preview(path):
    """A sunset-lit contact render of the cars, to check the shapes."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 32
    scene.cycles.use_denoising = False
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
        build_lamp()
        export("turbo-scenery.glb")


main()
