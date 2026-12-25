"""Penalty Kings art: championship goal with fine diamond net, pro match ball,
articulated goalkeeper and striker parts, and the night stadium (floodlight towers,
stands, advertising board frames).

Run: blender -b -P tools/blender/build_penalty.py

Everything is authored in GAME coordinates (Y up, the goal line at z = 0, the pitch
and camera towards +z, the net towards -z) and converted to Blender's Z-up on the way
in, so the exported glTF (Y-up) lands exactly where client/src/penalty/World.tsx draws.

Player parts are separate objects whose origins sit on their joints, hanging down -Y,
so the existing articulated rig (and every dive, save and kick animation) drives them.
"""
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "models"))
TAU = math.tau
GOAL_HALF = 3.66
GOAL_HEIGHT = 2.44
NET_DEPTH = 2.0
BALL_RADIUS = 0.15


def B(p):
    """Game coordinates (x, y up, z) -> Blender (x, -z, y)."""
    return Vector((p[0], -p[2], p[1]))


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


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


class Builder:
    """Collects game-space geometry into one bmesh with material slots."""

    def __init__(self):
        self.bm = bmesh.new()
        self.mats = []

    def slot(self, name):
        if name not in self.mats:
            self.mats.append(name)
        return self.mats.index(name)

    def face(self, verts, mi, smooth=True):
        try:
            f = self.bm.faces.new(verts)
        except ValueError:
            return None
        f.material_index = mi
        f.smooth = smooth
        return f

    # --- primitives (game coordinates) ---
    def tube(self, points, radius, material, segs=10, caps=True, radii=None):
        mi = self.slot(material)
        pts = [Vector(p) for p in points]
        rings = []
        prev_side = None
        for i, p in enumerate(pts):
            d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            if prev_side is None:
                side = d.orthogonal().normalized()
            else:
                side = (prev_side - d * prev_side.dot(d))
                side = side.normalized() if side.length > 1e-6 else d.orthogonal().normalized()
            prev_side = side
            up = d.cross(side).normalized()
            r = radii[i] if radii else radius
            rings.append([self.bm.verts.new(B(p + (side * math.cos(TAU * k / segs) + up * math.sin(TAU * k / segs)) * r)) for k in range(segs)])
        for a, b in zip(rings, rings[1:]):
            for k in range(segs):
                self.face((a[k], a[(k + 1) % segs], b[(k + 1) % segs], b[k]), mi)
        if caps:
            self.face(list(reversed(rings[0])), mi, False)
            self.face(rings[-1], mi, False)

    def line(self, a, b, radius, material, segs=6):
        self.tube([a, b], radius, material, segs)

    def lathe(self, profile, material, segs=24, center=(0, 0, 0), axis="y", scale=(1, 1, 1), smooth=True):
        """profile: [(radius, height)] along axis, in local coords; revolved."""
        mi = self.slot(material)
        rings = []
        for r, h in profile:
            ring = []
            for k in range(segs):
                a = TAU * k / segs
                c, s = math.cos(a) * r, math.sin(a) * r
                if axis == "y":
                    p = (c, h, s)
                elif axis == "z":
                    p = (c, s, h)
                else:
                    p = (h, c, s)
                p = (p[0] * scale[0] + center[0], p[1] * scale[1] + center[1], p[2] * scale[2] + center[2])
                ring.append(self.bm.verts.new(B(p)) if r > 1e-6 else None)
            rings.append(ring)
        # collapse poles
        poles = {}
        for ri, ring in enumerate(rings):
            if ring[0] is None:
                r, h = profile[ri]
                if axis == "y":
                    p = (center[0], h * scale[1] + center[1], center[2])
                elif axis == "z":
                    p = (center[0], center[1], h * scale[2] + center[2])
                else:
                    p = (h * scale[0] + center[0], center[1], center[2])
                poles[ri] = self.bm.verts.new(B(p))
        for ri in range(len(rings) - 1):
            a, b = rings[ri], rings[ri + 1]
            for k in range(segs):
                j = (k + 1) % segs
                if a[0] is None and b[0] is None:
                    continue
                if a[0] is None:
                    self.face((poles[ri], b[j], b[k]), mi, smooth)
                elif b[0] is None:
                    self.face((a[k], a[j], poles[ri + 1]), mi, smooth)
                else:
                    self.face((a[k], a[j], b[j], b[k]), mi, smooth)

    def sphere(self, center, radius, material, scale=(1, 1, 1), segs=20, rings=12):
        prof = []
        for i in range(rings + 1):
            t = math.pi * i / rings
            prof.append((math.sin(t) * radius, -math.cos(t) * radius))
        prof[0] = (0.0, -radius)
        prof[-1] = (0.0, radius)
        self.lathe(prof, material, segs, center, "y", scale)

    def capsule(self, a, b, radius, material, segs=16, rings=6, r2=None):
        """Capsule from a to b (game coords) with optional different end radius."""
        a, b = Vector(a), Vector(b)
        r2 = radius if r2 is None else r2
        d = b - a
        length = d.length
        dn = d.normalized()
        side = dn.orthogonal().normalized()
        up = dn.cross(side).normalized()
        mi = self.slot(material)
        rows = []
        # bottom hemisphere
        for i in range(rings + 1):
            t = -math.pi / 2 + (math.pi / 2) * i / rings
            rows.append((a + dn * (math.sin(t) * radius), math.cos(t) * radius))
        for i in range(rings + 1):
            t = (math.pi / 2) * i / rings
            rows.append((b + dn * (math.sin(t) * r2), math.cos(t) * r2))
        made = []
        for c, r in rows:
            if r < 1e-6:
                made.append(self.bm.verts.new(B(c)))
            else:
                made.append([self.bm.verts.new(B(c + (side * math.cos(TAU * k / segs) + up * math.sin(TAU * k / segs)) * r)) for k in range(segs)])
        for i in range(len(made) - 1):
            p, q = made[i], made[i + 1]
            for k in range(segs):
                j = (k + 1) % segs
                if not isinstance(p, list) and not isinstance(q, list):
                    continue
                if not isinstance(p, list):
                    self.face((p, q[j], q[k]), mi)
                elif not isinstance(q, list):
                    self.face((p[k], p[j], q), mi)
                else:
                    self.face((p[k], p[j], q[j], q[k]), mi)

    def box(self, center, size, material, bevel=0.0, rotation=None, segments=2):
        mi = self.slot(material)
        tmp = bmesh.new()
        bmesh.ops.create_cube(tmp, size=1.0)
        bmesh.ops.scale(tmp, vec=Vector(size), verts=tmp.verts)
        if bevel > 0:
            bmesh.ops.bevel(tmp, geom=list(tmp.edges) + list(tmp.verts), offset=min(bevel, min(size) * 0.45), segments=segments, affect="EDGES", profile=0.6)
        if rotation is not None:
            bmesh.ops.rotate(tmp, matrix=rotation, verts=tmp.verts)
        bmesh.ops.translate(tmp, vec=Vector(center), verts=tmp.verts)
        vmap = {v: self.bm.verts.new(B(v.co)) for v in tmp.verts}
        for f in tmp.faces:
            nf = self.face([vmap[v] for v in f.verts], mi, True)
        tmp.free()

    def finish(self, name, parent=None, location=(0, 0, 0)):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-6)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for m in self.mats:
            mesh.materials.append(bpy.data.materials[m])
        for p in mesh.polygons:
            pass
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        if parent:
            obj.parent = parent
        obj.location = B(location)
        return obj


def empty(name):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    return o


def export(filename):
    os.makedirs(ROOT, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(ROOT, filename), export_format="GLB", export_apply=True, export_yup=True)
    print("WROTE", filename, os.path.getsize(os.path.join(ROOT, filename)))


# ------------------------------------------------------------------ goal

def sag_curve(a, b, sag, n=14):
    a, b = Vector(a), Vector(b)
    return [tuple(a.lerp(b, i / n) + Vector((0, -math.sin(math.pi * i / n) * sag, 0))) for i in range(n + 1)]


def diamond_net(b, corners, material, spacing=0.125, radius=0.0065):
    """Diamond mesh net on a planar quad given as 4 corners (loop order)."""
    c = [Vector(p) for p in corners]
    # use two edge directions
    u = c[1] - c[0]
    v = c[3] - c[0]
    lu, lv = u.length, v.length
    u.normalize()
    v.normalize()
    # lines u - v = k and u + v = k in the (u, v) param plane, clipped to rect
    step = spacing * math.sqrt(2)
    for sign in (1, -1):
        k = -lv - step
        while k < lu + lv + step:
            # param line: s - sign*t = k  -> points (s, t)
            pts = []
            # intersect with the four borders s=0, s=lu, t=0, t=lv
            cands = []
            for s in (0.0, lu):
                t = (s - k) * sign
                if -1e-6 <= t <= lv + 1e-6:
                    cands.append((s, t))
            for t in (0.0, lv):
                s = k + sign * t
                if -1e-6 <= s <= lu + 1e-6:
                    cands.append((s, t))
            uniq = []
            for p in cands:
                if not any(abs(p[0] - q[0]) < 1e-5 and abs(p[1] - q[1]) < 1e-5 for q in uniq):
                    uniq.append(p)
            if len(uniq) >= 2:
                p0 = c[0] + u * uniq[0][0] + v * uniq[0][1]
                p1 = c[0] + u * uniq[1][0] + v * uniq[1][1]
                if (p1 - p0).length > 0.01:
                    b.line(tuple(p0), tuple(p1), radius, material, 4)
            k += step


def build_goal():
    clear()
    mat("GoalAlloy", (0.86, 0.88, 0.91), 0.22, 1.0, coat=0.35)
    mat("GoalAlloyDark", (0.42, 0.45, 0.5), 0.35, 1.0)
    mat("GoalRope", (0.08, 0.085, 0.1), 0.7, 0.2)
    mat("GoalNetCord", (0.9, 0.92, 0.95), 0.62, 0.0)
    mat("GoalGroundBar", (0.8, 0.82, 0.85), 0.3, 1.0)
    root = empty("PenaltyGoal")
    b = Builder()
    R = 0.06
    # posts and crossbar: rounded aluminium with a slight brushed collar at the joints
    for x in (-GOAL_HALF, GOAL_HALF):
        b.lathe([(0, -0.02), (R * 0.9, -0.02), (R, 0.0), (R, GOAL_HEIGHT - 0.02), (R * 0.96, GOAL_HEIGHT + 0.02), (0, GOAL_HEIGHT + 0.02)], "GoalAlloy", 28, (x, 0, 0))
        # post foot plate
        b.lathe([(0, -0.005), (0.1, -0.005), (0.105, 0.012), (0.08, 0.03), (R, 0.03)], "GoalAlloyDark", 24, (x, 0, 0))
    # crossbar along x
    b.tube([(-GOAL_HALF - 0.02, GOAL_HEIGHT, 0), (GOAL_HALF + 0.02, GOAL_HEIGHT, 0)], R, "GoalAlloy", 28)
    # rounded elbow joints where posts meet the crossbar
    for x in (-GOAL_HALF, GOAL_HALF):
        b.sphere((x, GOAL_HEIGHT, 0), R * 1.08, "GoalAlloy", segs=24, rings=14)
        # net hooks
        for k in range(9):
            y = 0.18 + k * 0.26
            b.sphere((x + math.copysign(R + 0.012, x), y, -0.035), 0.012, "GoalAlloyDark", segs=8, rings=6)
    for k in range(25):
        x = -GOAL_HALF + 0.2 + k * (2 * GOAL_HALF - 0.4) / 24
        b.sphere((x, GOAL_HEIGHT + R + 0.01, -0.035), 0.011, "GoalAlloyDark", segs=8, rings=6)

    # angled rear stanchions and ground frame
    back_top = GOAL_HEIGHT * 0.86
    rear = -NET_DEPTH
    for s in (-1, 1):
        x = s * GOAL_HALF
        b.tube([(x, GOAL_HEIGHT - 0.02, -0.05), (x, back_top, rear + 0.1), (x, 0.9, rear - 0.02), (x, 0.03, rear - 0.02)], 0.034, "GoalAlloy", 14,
               radii=[0.034, 0.034, 0.036, 0.04])
        # side ground bar
        b.tube([(x, 0.035, 0.0), (x, 0.035, rear - 0.02)], 0.03, "GoalGroundBar", 12)
        # small brace from post to side bar
        b.tube([(x, 0.32, -0.02), (x, 0.035, -0.5)], 0.018, "GoalAlloyDark", 8)
        b.lathe([(0, 0), (0.07, 0), (0.07, 0.02), (0, 0.02)], "GoalAlloyDark", 16, (x, 0, rear - 0.02))
    b.tube([(-GOAL_HALF, 0.035, rear - 0.02), (GOAL_HALF, 0.035, rear - 0.02)], 0.03, "GoalGroundBar", 12)
    b.tube([(-GOAL_HALF, back_top, rear + 0.1), (GOAL_HALF, back_top, rear + 0.1)], 0.026, "GoalAlloy", 12)
    # tension ropes: from the rear top rail down to ground anchors, plus side stays
    for s in (-1, 1):
        x = s * GOAL_HALF
        for y in (0.5, 1.1, 1.7):
            yy = back_top * (1 - (back_top - y) / back_top) if False else y
            z = rear + 0.1 - (back_top - yy) / back_top * 0.12
            b.tube(sag_curve((x, yy, z - 0.01), (x, 0.05, rear - 0.75), 0.02, 8), 0.009, "GoalRope", 5)
        b.tube(sag_curve((x, back_top, rear + 0.08), (x * 1.0, 0.05, rear - 0.95), 0.03, 8), 0.01, "GoalRope", 5)
    for k in range(7):
        x = -GOAL_HALF + (k + 0.5) * 2 * GOAL_HALF / 7
        b.tube(sag_curve((x, back_top - 0.01, rear + 0.08), (x, 0.05, rear - 0.8), 0.025, 8), 0.008, "GoalRope", 5)
    frame = b.finish("GoalFrame", root)

    # net: back panel slopes from the rear top rail down to the rear ground bar; roof from crossbar to rear rail
    n = Builder()
    top_back_z = rear + 0.1
    diamond_net(n, [(-GOAL_HALF, back_top, top_back_z), (GOAL_HALF, back_top, top_back_z), (GOAL_HALF, 0.04, rear - 0.02), (-GOAL_HALF, 0.04, rear - 0.02)], "GoalNetCord")
    diamond_net(n, [(-GOAL_HALF, GOAL_HEIGHT - 0.01, -0.04), (GOAL_HALF, GOAL_HEIGHT - 0.01, -0.04), (GOAL_HALF, back_top, top_back_z), (-GOAL_HALF, back_top, top_back_z)], "GoalNetCord")
    for s in (-1, 1):
        x = s * GOAL_HALF
        # side panel bounded by post, roof edge, stanchion and ground
        diamond_net(n, [(x, GOAL_HEIGHT - 0.02, -0.04), (x, back_top, top_back_z), (x, 0.04, rear - 0.02), (x, 0.02, -0.02)], "GoalNetCord")
    net = n.finish("GoalNet", root)
    export("penalty-goal.glb")


# ------------------------------------------------------------------ ball

PHI = (1 + math.sqrt(5)) / 2


def build_ball():
    clear()
    mat("BallWhite", (0.9, 0.91, 0.93), 0.34, 0.0, coat=0.7)
    mat("BallBlack", (0.018, 0.02, 0.026), 0.3, 0.0, coat=0.7)
    mat("BallSeam", (0.05, 0.05, 0.06), 0.8, 0.0)
    mat("BallGold", (0.95, 0.68, 0.18), 0.28, 0.85)
    root = empty("PenaltyBall")
    # truncated icosahedron faces: pentagons around 12 icosahedron vertices, hexagons around 20 faces
    verts = []
    for s1 in (-1, 1):
        for s2 in (-1, 1):
            verts += [(0, s1 * 1, s2 * PHI), (s1 * 1, s2 * PHI, 0), (s1 * PHI, 0, s2 * 1)]
    verts = [Vector(v).normalized() for v in verts]
    # icosahedron faces: triples of mutually nearest vertices
    dmin = min((a - b).length for i, a in enumerate(verts) for b in verts[i + 1:])
    faces = []
    for i in range(12):
        for j in range(i + 1, 12):
            for k in range(j + 1, 12):
                if all(abs((verts[a] - verts[c]).length - dmin) < 1e-4 for a, c in ((i, j), (j, k), (i, k))):
                    faces.append((i, j, k))
    centers = []  # (direction, sides)
    for v in verts:
        centers.append((v, 5))
    for f in faces:
        centers.append(((verts[f[0]] + verts[f[1]] + verts[f[2]]).normalized(), 6))

    def panel_points(direction, sides):
        # corners are where three faces meet: each corner is shared; compute via neighbouring centers
        neigh = sorted(((c, s) for c, s in centers if c is not direction), key=lambda cs: (cs[0] - direction).length)[:sides]
        corners = []
        for c, s in neigh:
            # second neighbour adjacent to c
            others = sorted((cc for cc, ss in neigh if cc is not c), key=lambda cc: (cc - c).length)[:2]
            for o in others:
                p = (direction + c + o).normalized()
                if not any((p - q).length < 1e-4 for q in corners):
                    corners.append(p)
        # order around direction
        t = direction.orthogonal().normalized()
        u = direction.cross(t)
        corners.sort(key=lambda p: math.atan2(p.dot(u), p.dot(t)))
        return corners

    b = Builder()
    R = BALL_RADIUS
    seam_w = 0.13  # fraction of panel radius used by the seam groove
    for direction, sides in centers:
        corners = panel_points(direction, sides)
        material = "BallBlack" if sides == 5 else "BallWhite"
        # subdivide each panel edge into segments, build rings from centre to edge
        outline = []
        per_edge = 4
        for i in range(len(corners)):
            a, c = corners[i], corners[(i + 1) % len(corners)]
            for k in range(per_edge):
                t = k / per_edge
                # slerp
                ang = a.angle(c)
                p = (a * math.sin((1 - t) * ang) + c * math.sin(t * ang)) / math.sin(ang)
                outline.append(p.normalized())
        n_out = len(outline)
        rings_t = [0.0, 0.45, 0.72, 0.86, 0.93, 0.975, 1.0]
        heights = [1.0, 1.0, 0.999, 0.996, 0.988, 0.972, 0.962]
        rings = []
        for t, h in zip(rings_t, heights):
            if t == 0.0:
                rings.append([b.bm.verts.new(B(direction * R * h))])
                continue
            ring = []
            for p in outline:
                ang = direction.angle(p)
                q = (direction * math.sin((1 - t) * ang) + p * math.sin(t * ang)) / math.sin(ang)
                ring.append(b.bm.verts.new(B(q.normalized() * R * h)))
            rings.append(ring)
        mi_panel = b.slot(material)
        mi_seam = b.slot("BallSeam")
        c0 = rings[0][0]
        for k in range(n_out):
            j = (k + 1) % n_out
            b.face((c0, rings[1][k], rings[1][j]), mi_panel)
        for ri in range(1, len(rings) - 1):
            mi = mi_seam if ri >= len(rings) - 3 else mi_panel
            for k in range(n_out):
                j = (k + 1) % n_out
                b.face((rings[ri][k], rings[ri + 1][k], rings[ri + 1][j], rings[ri][j]), mi)
    # inner dark core so seam gaps never show the background
    b.sphere((0, 0, 0), R * 0.955, "BallSeam", segs=32, rings=20)
    # small gold championship ring accents at the centre of two opposite hexagons
    for direction, sides in centers:
        if sides == 6 and abs(direction.y) > 0.9:
            t = direction.orthogonal().normalized()
            u = direction.cross(t)
            pts = [tuple((direction * R * 0.999 + (t * math.cos(TAU * k / 40) + u * math.sin(TAU * k / 40)) * R * 0.2).normalized() * R * 1.002) for k in range(41)]
            b.tube(pts, R * 0.018, "BallGold", 6, caps=False)
    b.finish("MatchBall", root)
    export("penalty-ball.glb")


# ------------------------------------------------------------------ players

KITS = {
    "Keeper": dict(shirt=(0.95, 0.15, 0.02), trim=(0.025, 0.008, 0.06), shorts=(0.014, 0.008, 0.035), socks=(0.95, 0.15, 0.02),
                   boots=(0.92, 0.92, 0.9), skin=(0.58, 0.3, 0.17), hair=(0.02, 0.012, 0.008), gloves=(0.78, 0.98, 0.05)),
    "Striker": dict(shirt=(0.42, 0.012, 0.028), trim=(0.98, 0.6, 0.08), shorts=(0.9, 0.88, 0.8), socks=(0.42, 0.012, 0.028),
                    boots=(0.98, 0.6, 0.08), skin=(0.4, 0.19, 0.1), hair=(0.008, 0.005, 0.004), gloves=None),
}


def player_materials(tag, kit):
    mat(tag + "Shirt", kit["shirt"], 0.72, 0.0)
    mat(tag + "ShirtDark", tuple(c * 0.55 for c in kit["shirt"]), 0.75, 0.0)
    mat(tag + "Trim", kit["trim"], 0.6, 0.0)
    mat(tag + "Shorts", kit["shorts"], 0.78, 0.0)
    mat(tag + "Socks", kit["socks"], 0.85, 0.0)
    mat(tag + "Boots", kit["boots"], 0.28, 0.1, coat=0.6)
    mat(tag + "Sole", (0.03, 0.03, 0.035), 0.6, 0.0)
    mat(tag + "Skin", kit["skin"], 0.62, 0.0)
    mat(tag + "Hair", kit["hair"], 0.55, 0.0)
    mat(tag + "Eye", (0.012, 0.008, 0.006), 0.2, 0.0)
    if kit["gloves"]:
        mat(tag + "Gloves", kit["gloves"], 0.55, 0.0)
        mat(tag + "GlovePalm", (0.9, 0.9, 0.86), 0.8, 0.0)
        mat(tag + "GloveStrap", tuple(c * 0.4 for c in kit["shirt"]), 0.6, 0.0)


def build_players():
    clear()
    root = empty("PenaltyPlayers")
    for tag, kit in KITS.items():
        player_materials(tag, kit)
        shirt, trim, shorts, socks = tag + "Shirt", tag + "Trim", tag + "Shorts", tag + "Socks"
        skin, hair = tag + "Skin", tag + "Skin"

        # hips / shorts (origin at hips)
        b = Builder()
        b.lathe([(0, -0.2), (0.15, -0.2), (0.185, -0.17), (0.195, -0.08), (0.19, 0.02), (0.17, 0.07), (0, 0.08)], shorts, 28, scale=(1, 1, 0.76))
        for s in (-1, 1):
            b.lathe([(0.0, -0.205), (0.1, -0.205), (0.104, -0.18), (0.1, -0.17)], trim, 18, (s * 0.1, 0, 0), scale=(1, 1, 0.8))
        b.finish(tag + "_Hips", root)

        # torso (origin at hips): athletic shirt with collar, shoulder panels, hem band
        b = Builder()
        prof = [(0.001, 0.0), (0.165, 0.01), (0.172, 0.1), (0.176, 0.2), (0.19, 0.32), (0.215, 0.43), (0.226, 0.5), (0.21, 0.56), (0.15, 0.6), (0.075, 0.62), (0.001, 0.625)]
        b.lathe(prof, shirt, 32, (0, 0.07, 0), scale=(1.06, 1, 0.7))
        b.lathe([(0.176, 0.075), (0.18, 0.075), (0.181, 0.12), (0.177, 0.12)], trim, 32, (0, 0.07, 0), scale=(1.06, 1, 0.7))
        # collar
        b.lathe([(0.07, 0.615), (0.092, 0.6), (0.1, 0.62), (0.078, 0.64), (0.066, 0.63)], trim, 24, (0, 0.07, 0), scale=(1.06, 1, 0.78))
        # chest trim stripe across the shoulders (raglan look)
        for s in (-1, 1):
            b.tube([(s * 0.1, 0.66, 0.1), (s * 0.19, 0.6, 0.11), (s * 0.235, 0.52, 0.06)], 0.012, trim, 6)
        if tag == "Striker":
            # number 9 on the back (local -z, matching the original placement)
            z = -0.158
            y0 = 0.4
            bars = [(-0.05, 0, 0.026, 0.15), (0.03, 0.062, 0.07, 0.026), (0.03, -0.062, 0.07, 0.026), (0.006, 0, 0.026, 0.15), (0.056, 0, 0.026, 0.15)]
            for x, y, w, h in bars:
                b.box((-x, y0 + y, z - 0.004), (w, h, 0.01), trim, bevel=0.004, segments=1)
            # small crest on the chest
            b.box((0.085, 0.5, 0.15), (0.05, 0.06, 0.012), trim, bevel=0.01, segments=2)
        else:
            # keeper chest badge and padded elbow-free shoulder panels
            b.box((0.085, 0.5, 0.15), (0.05, 0.06, 0.012), trim, bevel=0.01, segments=2)
            b.lathe([(0.15, 0.5), (0.2, 0.5), (0.215, 0.56), (0.15, 0.6)], tag + "ShirtDark", 32, (0, 0.07, 0), scale=(1.07, 1, 0.71))
        b.finish(tag + "_Torso", root)

        # head (origin at neck base)
        b = Builder()
        b.lathe([(0, -0.05), (0.06, -0.05), (0.056, 0.02), (0.05, 0.08), (0.058, 0.1)], skin, 18)
        b.sphere((0, 0.165, 0.004), 0.122, skin, scale=(0.92, 1.08, 0.98), segs=28, rings=18)
        # jaw / chin
        b.sphere((0, 0.1, 0.035), 0.078, skin, scale=(0.95, 0.8, 1.0), segs=20, rings=12)
        # nose and ears
        b.sphere((0, 0.165, 0.118), 0.024, skin, scale=(0.8, 1.1, 1.0), segs=12, rings=8)
        for s in (-1, 1):
            b.sphere((s * 0.112, 0.165, 0.0), 0.03, skin, scale=(0.45, 1.0, 0.7), segs=12, rings=8)
            b.sphere((s * 0.042, 0.178, 0.112), 0.014, tag + "Eye", scale=(1.1, 0.8, 0.6), segs=10, rings=8)
            b.tube([(s * 0.02, 0.205, 0.112), (s * 0.045, 0.21, 0.11), (s * 0.066, 0.204, 0.1)], 0.006, tag + "Hair", 5)
        # hair cap with a styled front hairline
        b.sphere((0, 0.2, -0.008), 0.129, tag + "Hair", scale=(0.95, 0.98, 1.02), segs=28, rings=12)
        b.sphere((0, 0.235, 0.06), 0.085, tag + "Hair", scale=(1.25, 0.55, 0.9), segs=20, rings=10)
        if tag == "Keeper":
            # headband
            b.lathe([(0.118, 0.2), (0.128, 0.2), (0.13, 0.235), (0.12, 0.235)], trim, 28, (0, 0, 0), scale=(0.95, 1, 1.0))
        b.finish(tag + "_Head", root)

        # upper arm (origin at shoulder, hangs down)
        b = Builder()
        b.sphere((0, 0, 0), 0.08, shirt, segs=18, rings=12)
        b.capsule((0, -0.02, 0), (0, -0.17, 0), 0.074, shirt, 18, 5, 0.064)
        b.lathe([(0.06, -0.2), (0.068, -0.2), (0.068, -0.165), (0.062, -0.165)], trim, 18)
        if not kit["gloves"]:
            b.capsule((0, -0.19, 0), (0, -0.29, 0), 0.052, skin, 16, 5, 0.047)
        else:
            b.capsule((0, -0.19, 0), (0, -0.29, 0), 0.056, shirt, 16, 5, 0.05)
        b.finish(tag + "_UpperArm", root)

        # forearm (origin at elbow)
        b = Builder()
        b.sphere((0, 0, 0), 0.05, shirt if kit["gloves"] else skin, segs=14, rings=10)
        if kit["gloves"]:
            b.capsule((0, -0.02, 0), (0, -0.25, 0), 0.05, shirt, 16, 5, 0.044)
        else:
            b.capsule((0, -0.02, 0), (0, -0.25, 0), 0.048, skin, 16, 5, 0.036)
            b.sphere((0, -0.3, 0.005), 0.05, skin, scale=(0.85, 1.15, 0.6), segs=14, rings=10)
            for k in range(4):
                b.capsule((-0.03 + k * 0.02, -0.32, 0.01), (-0.032 + k * 0.021, -0.37, 0.012), 0.009, skin, 6, 3)
        b.finish(tag + "_Forearm", root)

        if kit["gloves"]:
            # goalkeeper glove (origin at wrist): wide padded backhand, fingers, wrist strap
            b = Builder()
            g = tag + "Gloves"
            b.lathe([(0.0, 0.0), (0.05, 0.0), (0.056, -0.03), (0.056, -0.07), (0.05, -0.085)], tag + "GloveStrap", 18, scale=(1.1, 1, 0.8))
            b.sphere((0, -0.16, 0.0), 0.07, g, scale=(1.15, 1.35, 0.55), segs=20, rings=14)
            b.sphere((0, -0.16, 0.03), 0.062, tag + "GlovePalm", scale=(1.05, 1.25, 0.35), segs=18, rings=12)
            for k in range(4):
                x = -0.052 + k * 0.034
                b.capsule((x, -0.22, 0.0), (x * 1.1, -0.31 - (0.012 if k in (1, 2) else 0), 0.0), 0.017, g, 8, 4, 0.014)
                b.box((x * 1.05, -0.25, -0.02), (0.026, 0.05, 0.012), tag + "GloveStrap", bevel=0.004, segments=1)
            b.capsule((0.07, -0.15, 0.005), (0.115, -0.22, 0.01), 0.019, g, 8, 4, 0.015)
            b.finish(tag + "_Glove", root)

        # thigh (origin at hip joint)
        b = Builder()
        b.capsule((0, 0.0, 0), (0, -0.2, 0), 0.094, shorts, 18, 5, 0.084)
        b.lathe([(0.08, -0.235), (0.09, -0.235), (0.09, -0.2), (0.084, -0.2)], trim, 18)
        b.capsule((0, -0.23, 0), (0, -0.42, 0), 0.07, skin, 16, 5, 0.064)
        b.sphere((0, -0.43, 0.012), 0.066, skin, segs=14, rings=10)
        b.finish(tag + "_Thigh", root)

        # shin (origin at knee)
        b = Builder()
        b.capsule((0, -0.02, -0.005), (0, -0.36, 0), 0.068, socks, 18, 5, 0.05)
        b.lathe([(0.064, -0.07), (0.072, -0.07), (0.072, -0.04), (0.066, -0.04)], trim, 18)
        b.lathe([(0.048, -0.37), (0.056, -0.37), (0.056, -0.33), (0.05, -0.33)], trim, 18)
        b.finish(tag + "_Shin", root)

        # boot (origin at ankle): sculpted boot with toe cap, heel, sole and studs
        b = Builder()
        boot = tag + "Boots"
        b.sphere((0, -0.035, 0.055), 0.066, boot, scale=(0.95, 0.8, 1.75), segs=20, rings=12)
        b.sphere((0, -0.02, -0.02), 0.058, boot, scale=(0.95, 1.05, 0.9), segs=18, rings=12)
        b.box((0, -0.078, 0.05), (0.118, 0.02, 0.25), tag + "Sole", bevel=0.008, segments=2)
        b.sphere((0, -0.03, 0.13), 0.05, boot, scale=(1.0, 0.7, 0.9), segs=16, rings=10)
        # side stripe
        for s in (-1, 1):
            b.tube([(s * 0.058, -0.02, -0.02), (s * 0.062, -0.03, 0.06), (s * 0.05, -0.035, 0.13)], 0.007, trim if tag == "Keeper" else shirt, 5)
        for sx in (-0.035, 0.035):
            for sz in (-0.03, 0.05, 0.12):
                b.lathe([(0, -0.1), (0.011, -0.1), (0.013, -0.086)], tag + "Sole", 8, (sx, 0, sz))
        # laces
        for k in range(3):
            b.tube([(-0.025, 0.012 - k * 0.004, 0.02 + k * 0.03), (0.025, 0.012 - k * 0.004, 0.02 + k * 0.03)], 0.004, tag + "Sole", 4)
        b.finish(tag + "_Boot", root)
    export("penalty-players.glb")


# ------------------------------------------------------------------ stadium

def build_stadium():
    clear()
    mat("TowerSteel", (0.32, 0.35, 0.4), 0.42, 0.85)
    mat("TowerSteelDark", (0.12, 0.13, 0.16), 0.5, 0.7)
    mat("LampHousing", (0.08, 0.085, 0.1), 0.4, 0.6)
    mat("LampGlass", (0.95, 0.98, 1.0), 0.1, 0.0, emit=(0.9, 0.96, 1.0), power=6.0)
    mat("StandConcrete", (0.09, 0.105, 0.13), 0.85, 0.0)
    mat("StandConcreteEdge", (0.16, 0.18, 0.21), 0.8, 0.0)
    mat("SeatHome", (0.55, 0.05, 0.08), 0.5, 0.0, coat=0.3)
    mat("SeatAway", (0.85, 0.62, 0.12), 0.5, 0.0, coat=0.3)
    mat("RoofMetal", (0.06, 0.07, 0.09), 0.45, 0.7)
    mat("RoofTrim", (0.95, 0.68, 0.18), 0.3, 0.9)
    mat("BoardFrame", (0.05, 0.055, 0.07), 0.35, 0.8)
    mat("BoardLed", (0.2, 0.9, 1.0), 0.3, 0.0, emit=(0.15, 0.8, 1.0), power=2.5)
    mat("RailSteel", (0.55, 0.58, 0.62), 0.3, 1.0)
    root = empty("PenaltyStadium")

    # --- floodlight towers: lattice masts with a big lamp bank, behind the stands
    t = Builder()
    for s in (-1, 1):
        x = s * 9.8
        z = -13.2
        top = 5.7
        base_w, top_w = 0.75, 0.32
        legs = []
        for cx in (-1, 1):
            for cz in (-1, 1):
                legs.append((cx, cz))
        def width(y):
            return base_w + (top_w - base_w) * (y / top)
        for cx, cz in legs:
            t.tube([(x + cx * base_w, 0, z + cz * base_w), (x + cx * top_w, top, z + cz * top_w)], 0.07, "TowerSteel", 8)
        levels = 11
        for i in range(levels):
            y0 = top * i / levels
            y1 = top * (i + 1) / levels
            w0, w1 = width(y0), width(y1)
            for (ax, az), (bx, bz) in (((-1, -1), (1, -1)), ((1, -1), (1, 1)), ((1, 1), (-1, 1)), ((-1, 1), (-1, -1))):
                t.line((x + ax * w0, y0, z + az * w0), (x + bx * w0, y0, z + bz * w0), 0.03, "TowerSteel", 5)
                if i % 2 == 0:
                    t.line((x + ax * w0, y0, z + az * w0), (x + bx * w1, y1, z + bz * w1), 0.025, "TowerSteel", 5)
                else:
                    t.line((x + bx * w0, y0, z + bz * w0), (x + ax * w1, y1, z + az * w1), 0.025, "TowerSteel", 5)
        t.box((x, 0.25, z), (2.2, 0.5, 2.2), "StandConcrete", bevel=0.05)
        # lamp bank: tilted housing with 6x4 lamps facing the pitch
        bank = empty("bank")
        head = Builder()
        hw, hh = 4.2, 2.1
        head.box((0, 0, -0.18), (hw, hh, 0.3), "LampHousing", bevel=0.06)
        head.box((0, hh / 2 + 0.05, -0.1), (hw + 0.2, 0.12, 0.6), "LampHousing", bevel=0.03)
        for r in range(4):
            for c in range(6):
                lx = -hw / 2 + 0.42 + c * (hw - 0.84) / 5
                ly = -hh / 2 + 0.36 + r * (hh - 0.72) / 3
                head.lathe([(0.0, -0.1), (0.2, -0.1), (0.22, 0.0), (0.2, 0.05), (0.0, 0.05)], "LampHousing", 14, (lx, ly, 0), "z")
                head.lathe([(0.0, 0.03), (0.17, 0.03), (0.17, 0.045), (0.0, 0.045)], "LampGlass", 14, (lx, ly, 0), "z")
        obj = head.finish("FloodBank", root)
        # aim at the penalty area: tilt down and inward
        target = Vector((s * 4.0, 0.0, 2.0))
        pos = Vector((x, top + 0.9, z + 0.6))
        d = B(target) - B(pos)
        # local +z (game, lamp facing) -> blender -y
        rot = d.to_track_quat("-Y", "Z")
        obj.rotation_mode = "QUATERNION"
        obj.rotation_quaternion = rot
        obj.location = B(pos)
        # gantry under the bank
        t.box((x, top + 0.1, z), (1.4, 0.2, 1.2), "TowerSteelDark", bevel=0.03)
    t.finish("FloodlightTowers", root)

    # --- stands: tiered concrete with seat rows behind the back boards and along the sides
    st = Builder()
    rows = 9
    for row in range(rows):
        y = 0.55 * row
        z = -7.45 - row * 0.85
        st.box((0, y + 0.275, z), (50, 0.55, 0.85), "StandConcrete", bevel=0.03, segments=1)
        st.box((0, y + 0.555, z + 0.4), (50, 0.02, 0.06), "StandConcreteEdge", bevel=0.005, segments=1)
        # seat backs
        seat = "SeatHome" if row < 6 else "SeatAway"
        for k in range(62):
            sx = -24 + k * (48 / 61)
            if abs(sx) < 1.2 and row < 2:
                continue
            st.box((sx, y + 0.55 + 0.22, z - 0.3), (0.46, 0.44, 0.07), seat, bevel=0.03, segments=1)
        for side in (-1, 1):
            xs = side * (18.05 + row * 0.85)
            st.box((xs, y + 0.275, 4.5), (0.85, 0.55, 24), "StandConcrete", bevel=0.03, segments=1)
            for k in range(28):
                sz = -6.5 + k * (21 / 27)
                st.box((xs + side * 0.3, y + 0.55 + 0.22, sz), (0.07, 0.44, 0.46), seat, bevel=0.03, segments=1)
    # back wall and roof canopy with trusses
    st.box((0, 5.4, -15.4), (50, 1.4, 0.4), "StandConcrete", bevel=0.04)
    st.box((0, 6.6, -12.6), (51, 0.22, 6.2), "RoofMetal", bevel=0.05)
    st.box((0, 6.45, -9.55), (51, 0.12, 0.12), "RoofTrim", bevel=0.02)
    for k in range(13):
        x = -24 + k * 4
        st.tube([(x, 6.45, -9.7), (x, 5.2, -15.2)], 0.06, "TowerSteel", 6)
        st.line((x, 6.45, -9.7), (x + 2, 6.45, -15.2) if k < 12 else (x, 6.45, -15.2), 0.03, "TowerSteel", 5)
    for side in (-1, 1):
        st.box((side * 25.4, 5.4, 4.5), (0.4, 1.4, 24), "StandConcrete", bevel=0.04)
    # railings in front of the lower tier
    st.tube([(-24.5, 1.25, -6.9), (24.5, 1.25, -6.9)], 0.035, "RailSteel", 8)
    for k in range(25):
        x = -24 + k * 2
        st.line((x, 0.55, -6.9), (x, 1.25, -6.9), 0.025, "RailSteel", 5)
    st.finish("StadiumStands", root)

    # --- advertising board frames: slim bevelled housings with LED top strips
    bd = Builder()
    def board_frame(cx, cz, rot_y, width):
        cs, sn = math.cos(rot_y), math.sin(rot_y)
        def P(lx, ly, lz):
            return (cx + lx * cs + lz * sn, ly, cz - lx * sn + lz * cs)
        rot = Matrix.Rotation(-rot_y, 3, "Y")
        # blender rotation differs; build axis-aligned then rotate in game space manually via boxes is fine for rot 0,
        # for side boards rotate geometry about vertical axis.
        parts = [
            ((0, 0.05, -0.06), (width + 0.12, 0.1, 0.2)),
            ((0, 0.99, -0.06), (width + 0.12, 0.07, 0.16)),
            ((-width / 2 - 0.03, 0.5, -0.06), (0.07, 0.95, 0.16)),
            ((width / 2 + 0.03, 0.5, -0.06), (0.07, 0.95, 0.16)),
        ]
        for (lx, ly, lz), size in parts:
            bd.box(P(lx, ly, lz), size, "BoardFrame", bevel=0.015, segments=1, rotation=rot)
        bd.box(P(0, 1.035, -0.02), (width, 0.025, 0.04), "BoardLed", bevel=0.008, segments=1, rotation=rot)
        for k in range(int(width // 3)):
            lx = -width / 2 + 1.5 + k * 3
            bd.box(P(lx, 0.02, -0.25), (0.08, 0.06, 0.3), "BoardFrame", bevel=0.01, segments=1, rotation=rot)
    board_frame(0, -5.6, 0, 36)
    board_frame(-15.5, 3, math.pi / 2, 18)
    board_frame(15.5, 3, -math.pi / 2, 18)
    bd.finish("BoardFrames", root)
    export("penalty-stadium.glb")


build_goal()
build_ball()
build_players()
build_stadium()
