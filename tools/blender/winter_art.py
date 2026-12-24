"""Winter art for the Game Arena home screen, built and rendered in Blender.

Run: blender -b -P tools/blender/build_winter_home.py -- <targets>
Targets: ornaments beam garland title caps backdrop (default: all).
Everything is authored facing -Y; images are rendered with a straight-on camera.
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "winter"))
FONT = "/usr/share/fonts/truetype/sand-box/google/Cinzel Decorative/CinzelDecorative-Black.ttf"
TAU = math.tau


# ---------------------------------------------------------------- scene helpers
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(7)


def link(o):
    bpy.context.scene.collection.objects.link(o)
    return o


def mat(name, color, rough=0.5, metal=0.0, emit=None, power=1.0, coat=0.0, alpha=1.0, transmission=0.0, bump=0.0, bump_scale=40.0):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    b = t.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = 0.04
    b.inputs["Alpha"].default_value = alpha
    b.inputs["Transmission Weight"].default_value = transmission
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    if bump:
        coord, tex, node = t.nodes.new("ShaderNodeTexCoord"), t.nodes.new("ShaderNodeTexNoise"), t.nodes.new("ShaderNodeBump")
        tex.inputs["Scale"].default_value = bump_scale
        node.inputs["Strength"].default_value = bump
        node.inputs["Distance"].default_value = 0.03
        t.links.new(coord.outputs["Object"], tex.inputs["Vector"])
        t.links.new(tex.outputs["Fac"], node.inputs["Height"])
        t.links.new(node.outputs["Normal"], b.inputs["Normal"])
    return m


def snow_mat():
    return mat("snow", (0.72, 0.8, 0.93), 0.42, emit=(0.45, 0.6, 0.9), power=0.05, bump=0.5, bump_scale=26)


def gold_mat():
    return mat("gold", (0.93, 0.6, 0.16), 0.19, 1.0)


def silver_mat():
    return mat("silver", (0.8, 0.85, 0.95), 0.16, 1.0)


def glitter(name, color):
    return mat(name, color, 0.3, 1.0, bump=1.0, bump_scale=150)


def mesh_object(name, bm, material, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    if smooth:
        mesh.shade_smooth()
        mesh.set_sharp_from_angle(angle=math.radians(50))
    return link(bpy.data.objects.new(name, mesh))


def lathe(profile, material, center=(0, 0, 0), segs=96, ridges=0, depth=0.0, name="lathe"):
    """Spin (radius, height) pairs around the vertical, optionally with fluting."""
    bm = bmesh.new()
    rings = []
    cx, cy, cz = center
    for r, z in profile:
        ring = []
        for i in range(segs):
            a = TAU * i / segs
            rr = r * (1 + depth * math.cos(a * ridges)) if ridges else r
            ring.append(bm.verts.new((cx + math.cos(a) * rr, cy + math.sin(a) * rr, cz + z)))
        rings.append(ring)
    for p, q in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((p[i], p[j], q[j], q[i]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm, material)


def tube(points, radius, material, taper=1.0, resolution=4):
    curve = bpy.data.curves.new("tube", "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = "3D", radius, resolution, True
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for i, p in enumerate(points):
        spline.points[i].co = (*p, 1)
        spline.points[i].radius = 1 + (taper - 1) * i / max(1, len(points) - 1)
    curve.materials.append(material)
    return link(bpy.data.objects.new("tube", curve))


def sphere(center, radius, material, scale=(1, 1, 1), lumpy=0.0, subdiv=3):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=radius)
    for v in bm.verts:
        if lumpy:
            v.co *= 1 + noise.noise(v.co * (2.2 / radius) + Vector(center)) * lumpy
        v.co = Vector((v.co.x * scale[0], v.co.y * scale[1], v.co.z * scale[2])) + Vector(center)
    return mesh_object("sphere", bm, material)


def fused_snow(blobs, voxel):
    """Many soft lumps melted into one drift of snow. blobs: (center, radius, flatten)."""
    bm = bmesh.new()
    for center, radius, flat in blobs:
        part = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=radius)
        for v in part["verts"]:
            v.co = Vector((v.co.x, v.co.y, v.co.z * flat)) + Vector(center)
    o = mesh_object("drift", bm, snow_mat())
    remesh = o.modifiers.new("remesh", "REMESH")
    remesh.mode, remesh.voxel_size, remesh.use_smooth_shade = "VOXEL", voxel, True
    smooth = o.modifiers.new("smooth", "SMOOTH")
    smooth.factor, smooth.iterations = 0.6, 6
    return o


# ---------------------------------------------------------------- ornaments
BAUBLE_STYLES = {
    "red": ((0.62, 0.012, 0.025), "snowflakes", "gold"),
    "blue": ((0.015, 0.12, 0.6), "frost", "silver"),
    "green": ((0.008, 0.28, 0.09), "stripes", "gold"),
    "gold": ((0.82, 0.46, 0.07), "lattice", "gold"),
    "silver": ((0.62, 0.7, 0.85), "snowflakes", "silver"),
}


def ribbon_bow(x, y, z, size, material):
    def strip(path, width):
        bm = bmesh.new()
        rows = []
        for i, p in enumerate(path):
            t = i / (len(path) - 1)
            w = width * (0.55 + 0.45 * math.sin(math.pi * min(1, t * 1.1)))
            rows.append((bm.verts.new((p[0], p[1], p[2] + w)), bm.verts.new((p[0], p[1] - w * 0.25, p[2])), bm.verts.new((p[0], p[1], p[2] - w))))
        for a, b in zip(rows, rows[1:]):
            bm.faces.new((a[0], a[1], b[1], b[0]))
            bm.faces.new((a[1], a[2], b[2], b[1]))
        o = mesh_object("ribbon", bm, material)
        o.modifiers.new("thick", "SOLIDIFY").thickness = size * 0.025

    for side in (-1, 1):
        loop = []
        for i in range(29):
            a = TAU * i / 28
            loop.append((x + side * size * (1 - math.cos(a)) * 0.5, y - math.sin(a) * size * 0.1, z + size * (math.sin(a) * 0.32 + (1 - math.cos(a)) * 0.1)))
        strip(loop, size * 0.13)
        tail = [(x + side * size * (0.08 + t * 1.0), y + 0.02, z - size * (t * 0.55 - 0.16 * math.sin(t * 3))) for t in [i / 12 for i in range(13)]]
        strip(tail, size * 0.11)
    sphere((x, y - size * 0.06, z), size * 0.14, material, (1.1, 0.9, 1))


def bauble(x, z, r, style, y=0.0, bow=True):
    color, pattern, metal_name = BAUBLE_STYLES[style]
    paint = mat("paint_" + style, color, 0.13, 0.88, coat=1.0)
    metal = gold_mat() if metal_name == "gold" else silver_mat()
    sparkle = glitter("glitter_" + metal_name, (0.98, 0.72, 0.28) if metal_name == "gold" else (0.9, 0.94, 1.0))
    c = Vector((x, y, z))
    sphere(c, r, paint, subdiv=6)

    def on(lat, lon, lift=1.008):
        return c + Vector((math.cos(lat) * math.sin(lon), -math.cos(lat) * math.cos(lon), math.sin(lat))) * r * lift

    def band(lat, thick, material):
        tube([on(lat, TAU * i / 120) for i in range(121)], r * thick, material)

    def flake(lat, lon, size):
        for k in range(6):
            a = TAU * k / 6
            def at(d, off=0.0):
                return on(lat + math.sin(a + off) * d, lon + math.cos(a + off) * d / math.cos(lat), 1.012)
            tube([at(size * i / 6) for i in range(7)], r * 0.013, sparkle, 0.6, 2)
            for frac in (0.45, 0.72):
                for off in (-0.42, 0.42):
                    tube([at(size * frac), at(size * (frac + 0.2), off * 0.72)], r * 0.01, sparkle, 0.6, 2)
        sphere(on(lat, lon, 1.015), r * 0.035, metal)

    if pattern == "snowflakes":
        flake(0.0, 0.0, 0.46)
        flake(0.36, 1.05, 0.26)
        flake(-0.34, -1.0, 0.26)
        band(0.68, 0.015, sparkle)
        band(-0.68, 0.015, sparkle)
    elif pattern == "stripes":
        for lat, thick in ((0.2, 0.022), (-0.2, 0.022), (0.0, 0.065), (0.52, 0.016), (-0.52, 0.016)):
            band(lat, thick, sparkle)
        for i in range(28):
            for lat in (0.36, -0.36):
                sphere(on(lat, TAU * i / 28), r * 0.028, metal)
    elif pattern == "lattice":
        for k in range(10):
            for turn in (1, -1):
                tube([on(-1.15 + 2.3 * i / 60, TAU * k / 10 + turn * (-1.15 + 2.3 * i / 60) * 0.85) for i in range(61)], r * 0.012, metal, 1, 2)
        band(1.15, 0.022, sparkle)
        band(-1.15, 0.022, sparkle)
    else:  # frost: a snowy sparkle rising from the bottom and a swirl above it
        tube([on(-0.08 + 0.2 * math.sin(3 * TAU * i / 160), TAU * i / 160) for i in range(161)], r * 0.028, sparkle)
        tube([on(0.14 + 0.2 * math.sin(3 * TAU * i / 160), TAU * i / 160) for i in range(161)], r * 0.012, metal)
        for _ in range(520):
            lat = -math.pi / 2 + abs(random.gauss(0, 0.32))
            sphere(on(lat, random.uniform(-math.pi, math.pi), 1.0), r * random.uniform(0.008, 0.022), sparkle, subdiv=1)
        for _ in range(14):
            sphere(on(random.uniform(0.32, 0.9), random.uniform(-1.3, 1.3), 1.005), r * 0.022, sparkle, subdiv=2)
    # Fluted crown cap and wire loop.
    top = z + r * 0.955
    lathe([(r * 0.34, 0), (r * 0.335, r * 0.05), (r * 0.25, r * 0.09), (r * 0.235, r * 0.24), (r * 0.2, r * 0.27), (0, r * 0.28)], metal, (x, y, top), 144, 24, 0.055)
    for i in range(12):
        a = TAU * i / 12
        sphere((x + math.cos(a) * r * 0.33, y + math.sin(a) * r * 0.33, top + r * 0.005), r * 0.055, metal)
    tube([(x + math.cos(TAU * i / 24) * r * 0.11, y, top + r * 0.37 + math.sin(TAU * i / 24) * r * 0.11) for i in range(25)], r * 0.022, metal)
    if bow:
        velvet = mat("velvet_red", (0.5, 0.008, 0.02), 0.32, 0.25, coat=0.3) if style != "red" else mat("velvet_gold", (0.85, 0.52, 0.1), 0.28, 0.9)
        ribbon_bow(x, y - r * 0.3, top + r * 0.3, r * 0.62, velvet)
    return top + r * 0.48


def needles(points, count, reach, width=0.0075):
    greens = [mat("needle%d" % i, c, 0.45, coat=0.15) for i, c in enumerate(((0.008, 0.07, 0.03), (0.018, 0.13, 0.048), (0.05, 0.21, 0.085)))]
    meshes = [bmesh.new() for _ in greens]
    last = len(points) - 1
    for _ in range(count):
        t = random.random()
        seg = min(last - 1, int(t * last))
        p = points[seg].lerp(points[seg + 1], t * last - seg)
        forward = (points[seg + 1] - points[seg]).normalized()
        side = Vector((random.uniform(-1, 1), random.uniform(-1, 0.6), random.uniform(-1, 1))).normalized()
        d = (forward * 0.85 + side * 0.9).normalized()
        length = reach * random.uniform(0.7, 1.15) * (1 - t * 0.3)
        across = d.cross(Vector((0, 1, 0))).normalized() * width
        bm = meshes[random.randrange(3)]
        mid = p + d * length * 0.55
        a, b, m1, m2, tip = (bm.verts.new(v) for v in (p + across * 0.5, p - across * 0.5, mid + across, mid - across, p + d * length))
        bm.faces.new((a, b, m2, m1))
        bm.faces.new((m1, m2, tip))
    for bm, material in zip(meshes, greens):
        mesh_object("needles", bm, material, False)


def bough(start, direction, length, density=1.0, droop=0.24, snow=True):
    start, direction = Vector(start), Vector(direction).normalized()
    wood = mat("twig", (0.11, 0.055, 0.02), 0.8, bump=0.6)
    points = [start + direction * length * t + Vector((0, 0, -droop * length * t * t)) for t in [i / 10 for i in range(11)]]
    tube(points, 0.022, wood, 0.35)
    needles(points, int(520 * length * density), 0.27)
    for k in (2, 4, 6):
        side = 1 if k % 4 == 0 else -1
        forward = (points[k + 1] - points[k]).normalized()
        across = forward.cross(Vector((0, 1, 0))).normalized() * side
        twig = [points[k] + (forward * 0.7 + across * 0.55).normalized() * length * 0.32 * t for t in (0, 0.33, 0.66, 1)]
        tube(twig, 0.012, wood, 0.4)
        needles(twig, int(170 * length * density), 0.2)
    if snow:
        blobs = []
        for k in range(2, 10, 2):
            for _ in range(3):
                p = points[k] + Vector((random.uniform(-0.09, 0.09), -0.12, random.uniform(0.07, 0.11)))
                blobs.append((p, random.uniform(0.04, 0.075), 0.6))
        fused_snow(blobs, 0.016)


def berries(center, r=0.055):
    red = mat("berry", (0.55, 0.008, 0.012), 0.12, 0.2, coat=1.0)
    for dx, dz, dy in ((-0.07, 0, 0), (0.06, 0.02, -0.02), (0.0, -0.07, -0.05)):
        sphere(Vector(center) + Vector((dx, dy, dz)), r, red)


def pinecone(x, z, s, y=0.0, sprig=True):
    wood = mat("cone", (0.2, 0.082, 0.026), 0.55, coat=0.25, bump=0.8, bump_scale=30)
    tip = mat("cone_tip", (0.52, 0.34, 0.17), 0.6, bump=0.8, bump_scale=30)
    core = Vector((x, y, z))
    sphere(core, s * 0.34, wood, (1, 1, 2.2))
    count = 120
    for i in range(count):
        t = i / (count - 1)
        a = i * 2.399963
        radius = s * (0.2 + 0.46 * math.sin(math.pi * (0.1 + t * 0.82)))
        height = s * (0.92 - t * 1.9)
        out = Vector((math.cos(a), math.sin(a), 0))
        side = Vector((-out.y, out.x, 0))
        base = core + Vector((0, 0, height))
        length = radius * 0.85 + s * 0.08
        width = s * (0.09 + 0.1 * math.sin(math.pi * (0.1 + t * 0.82)))
        bm = bmesh.new()
        rows = []
        for u, w, lift in ((0.0, 0.35, 0.05), (0.45, 0.8, 0.0), (0.82, 1.0, -0.01), (1.0, 0.55, 0.09)):
            p = base + out * (length * u) + Vector((0, 0, lift * s - 0.14 * s * u))
            rows.append([bm.verts.new(p + side * width * w * k + Vector((0, 0, s * 0.035 * (1 - abs(k))))) for k in (-1, -0.5, 0, 0.5, 1)])
        for p, q in zip(rows, rows[1:]):
            for k in range(4):
                bm.faces.new((p[k], p[k + 1], q[k + 1], q[k]))
        o = mesh_object("scale", bm, wood)
        o.data.materials.append(tip)
        for polygon in o.data.polygons[-4:]:
            polygon.material_index = 1
        o.modifiers.new("thick", "SOLIDIFY").thickness = s * 0.055
    fused_snow([(core + Vector((random.uniform(-0.3, 0.3) * s, random.uniform(-0.4, 0.1) * s, s * random.uniform(0.82, 1.0))), s * random.uniform(0.17, 0.27), 0.6) for _ in range(9)], s * 0.055)
    if sprig:
        top = core + Vector((0, 0, s * 1.05))
        for dx in (-1, 1):
            bough(top + Vector((0, -0.05, 0)), (dx, -0.15, 0.3), s * 2.2, 0.8, 0.35, False)
        berries(top + Vector((0, -s * 0.5, 0)), s * 0.24)
    return z + s * 1.15


def star(x, z, r, material_name="gold", y=0.0):
    metal = gold_mat() if material_name == "gold" else silver_mat()
    sparkle = glitter("glitter_" + material_name, (0.98, 0.72, 0.28) if material_name == "gold" else (0.9, 0.94, 1.0))

    def shape(radius, inner, depth, yy, material):
        bm = bmesh.new()
        ring = []
        for i in range(10):
            a = math.pi / 2 + i * math.pi / 5
            rr = radius if i % 2 == 0 else radius * inner
            ring.append(bm.verts.new((x + math.cos(a) * rr, yy, z + math.sin(a) * rr)))
        front, back = bm.verts.new((x, yy - depth, z)), bm.verts.new((x, yy + depth, z))
        for i in range(10):
            bm.faces.new((ring[i], ring[(i + 1) % 10], front))
            bm.faces.new((ring[(i + 1) % 10], ring[i], back))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        mesh_object("star", bm, material, False)
        return [v for v in range(10)], [(x + math.cos(math.pi / 2 + i * math.pi / 5) * (radius if i % 2 == 0 else radius * inner), yy, z + math.sin(math.pi / 2 + i * math.pi / 5) * (radius if i % 2 == 0 else radius * inner)) for i in range(10)]

    _, edge = shape(r, 0.46, r * 0.22, y, metal)
    tube(edge + [edge[0]], r * 0.035, metal)
    shape(r * 0.58, 0.46, r * 0.2, y - r * 0.12, sparkle)
    for i in range(0, 10, 2):
        sphere(edge[i], r * 0.075, metal)
    for i in range(10):
        a, b = Vector(edge[i]), Vector(edge[(i + 1) % 10])
        for k in (0.33, 0.66):
            sphere(a.lerp(b, k) + Vector((0, -r * 0.04, 0)), r * 0.03, sparkle, subdiv=2)
    sphere((x, y - r * 0.34, z), r * 0.13, mat("ruby", (0.6, 0.01, 0.03), 0.05, 0.6, coat=1.0))
    tube([(x + math.cos(TAU * i / 24) * r * 0.1, y, z + r * 1.11 + math.sin(TAU * i / 24) * r * 0.1) for i in range(25)], r * 0.028, metal)
    return z + r * 1.2


def lantern(x, z, s, y=0.0, light=True):
    """A hexagonal brass and iron lantern with a lit candle. s is its half width."""
    iron = mat("iron", (0.035, 0.038, 0.048), 0.3, 0.95, bump=0.3)
    brass = mat("brass", (0.62, 0.38, 0.1), 0.24, 1.0)
    wax = mat("wax", (0.95, 0.82, 0.6), 0.45, emit=(1.0, 0.55, 0.2), power=0.9)
    flame = mat("flame", (1.0, 0.7, 0.25), 0.4, emit=(1.0, 0.6, 0.16), power=14)
    glass = mat("glass", (1.0, 0.82, 0.55), 0.03, alpha=0.2, emit=(1.0, 0.48, 0.1), power=0.55)
    h = s * 1.45
    corners = [(math.cos(TAU * i / 6 + math.pi / 6) * s, math.sin(TAU * i / 6 + math.pi / 6) * s) for i in range(6)]
    for i, (dx, dy) in enumerate(corners):
        nx, ny = corners[(i + 1) % 6]
        tube([(x + dx, y + dy, z - h), (x + dx, y + dy, z + h)], s * 0.075, iron)
        bm = bmesh.new()
        bm.faces.new([bm.verts.new(v) for v in ((x + dx, y + dy, z - h), (x + nx, y + ny, z - h), (x + nx, y + ny, z + h), (x + dx, y + dy, z + h))])
        mesh_object("pane", bm, glass, False)
        for zz in (z - h * 0.55, z + h * 0.55):
            mx, my = (dx + nx) / 2, (dy + ny) / 2
            tube([(x + dx, y + dy, zz), (x + mx, y + my, zz + (s * 0.22 if zz > z else -s * 0.22)), (x + nx, y + ny, zz)], s * 0.028, brass)
    hexa = lambda profile, material, base: lathe(profile, material, (x, y, base), 6)
    for base, profile, material in (
        (z + h, [(s * 1.08, -s * 0.06), (s * 1.2, s * 0.04), (s * 1.16, s * 0.16), (s * 0.98, s * 0.2)], brass),
        (z + h + s * 0.18, [(s * 1.34, 0), (s * 1.05, s * 0.3), (s * 0.55, s * 0.58), (s * 0.4, s * 0.78), (s * 0.46, s * 0.86), (s * 0.2, s * 1.0), (0, s * 1.02)], iron),
        (z - h, [(s * 0.98, s * 0.02), (s * 1.16, -s * 0.06), (s * 1.2, -s * 0.2), (s * 0.85, -s * 0.3), (s * 0.5, -s * 0.36), (s * 0.34, -s * 0.55), (0, -s * 0.6)], iron),
        (z - h, [(s * 1.22, -s * 0.12), (s * 1.26, -s * 0.16), (s * 1.2, -s * 0.2)], brass),
    ):
        hexa(profile, material, base)
    tube([(x + math.cos(TAU * i / 32) * s * 0.34, y, z + h + s * 1.48 + math.sin(TAU * i / 32) * s * 0.34) for i in range(33)], s * 0.07, brass)
    sphere((x, y, z - h - s * 0.72), s * 0.14, brass)
    lathe([(0, 0), (s * 0.3, 0), (s * 0.3, h * 0.92), (s * 0.24, h * 0.98), (0, h * 0.95)], wax, (x, y, z - h), 32)
    lathe([(0, 0), (s * 0.13, s * 0.14), (s * 0.15, s * 0.3), (s * 0.08, s * 0.55), (0, s * 0.78)], flame, (x, y, z - h + h * 0.98), 24)
    fused_snow([(Vector((x + random.uniform(-0.75, 0.75) * s, y - random.uniform(0.3, 0.9) * s, z + h + s * random.uniform(0.36, 0.55))), s * random.uniform(0.24, 0.38), 0.5) for _ in range(10)] + [(Vector((x, y, z + h + s * 1.14)), s * 0.3, 0.5)], s * 0.075)
    if light:
        lamp = bpy.data.lights.new("candle", "POINT")
        lamp.color, lamp.energy, lamp.shadow_soft_size = (1.0, 0.5, 0.15), 30 * s * s / 0.04 * 0.35, s * 0.4
        o = link(bpy.data.objects.new("candle", lamp))
        o.location = (x, y - s * 1.6, z)
    return z + h + s * 1.82


# ---------------------------------------------------------------- cameras, light, render
def studio(strength=0.55):
    """A dim blue room with bright soft boxes, so glossy things have something to mirror."""
    world = bpy.data.worlds.new("studio")
    bpy.context.scene.world = world
    world.use_nodes = True
    t = world.node_tree
    coord = t.nodes.new("ShaderNodeTexCoord")
    out = t.nodes["Background"]
    total = None

    def vec(op, a, b):
        n = t.nodes.new("ShaderNodeVectorMath")
        n.operation = op
        for socket, value in zip(n.inputs, (a, b)):
            if isinstance(value, bpy.types.NodeSocket):
                t.links.new(value, socket)
            else:
                socket.default_value = value
        return n

    total = None
    base = (0.09, 0.12, 0.22)
    spots = (((-0.6, -0.62, 0.5), 0.9, (7.0, 6.3, 5.4)), ((0.82, -0.5, 0.12), 0.95, (1.6, 2.4, 4.2)), ((0.1, -0.2, 0.97), 0.88, (3.0, 3.4, 4.2)), ((-0.15, -0.6, -0.79), 0.93, (2.4, 1.1, 0.4)), ((0.35, 0.8, 0.5), 0.9, (3.0, 3.0, 3.4)))
    current = None
    for direction, edge, color in spots:
        dot = vec("DOT_PRODUCT", coord.outputs["Generated"], tuple(Vector(direction).normalized()))
        rng = t.nodes.new("ShaderNodeMapRange")
        rng.interpolation_type = "SMOOTHSTEP"
        rng.inputs["From Min"].default_value, rng.inputs["From Max"].default_value = edge - 0.02, edge + 0.1
        t.links.new(dot.outputs["Value"], rng.inputs["Value"])
        scaled = vec("SCALE", color, (0, 0, 0))
        t.links.new(rng.outputs["Result"], scaled.inputs["Scale"])
        current = vec("ADD", scaled.outputs["Vector"], base if current is None else current.outputs["Vector"])
    t.links.new(current.outputs["Vector"], out.inputs["Color"])
    out.inputs["Strength"].default_value = strength


def sun(energy, color, rx, rz, angle=8):
    data = bpy.data.lights.new("sun", "SUN")
    data.energy, data.color, data.angle = energy, color, math.radians(angle)
    o = link(bpy.data.objects.new("sun", data))
    o.rotation_euler = (math.radians(rx), 0, math.radians(rz))


def key_lights():
    sun(2.2, (1.0, 0.9, 0.76), 50, -35)
    sun(0.7, (0.55, 0.7, 1.0), 70, 55)
    sun(1.6, (0.75, 0.86, 1.0), 130, 25)


def render(name, center, width, height, px_w, samples, transparent=True, jpeg=False):
    scene = bpy.context.scene
    cam = bpy.data.cameras.new("cam")
    cam.type, cam.ortho_scale = "ORTHO", max(width, height)
    o = link(bpy.data.objects.new("cam", cam))
    o.location, o.rotation_euler = (center[0], -20, center[1]), (math.pi / 2, 0, 0)
    scene.camera = o
    write(name, px_w, round(px_w * height / width), samples, transparent, jpeg)


def write(name, px_w, px_h, samples, transparent, jpeg=False):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.transparent_max_bounces = 16
    scene.render.film_transparent = transparent
    scene.render.resolution_x, scene.render.resolution_y = px_w, px_h
    scene.view_settings.view_transform = "Standard"
    settings = scene.render.image_settings
    settings.file_format = "JPEG" if jpeg else "PNG"
    settings.color_mode = "RGB" if jpeg else "RGBA"
    if jpeg:
        settings.quality = 90
    scene.render.filepath = os.path.join(OUT, name)
    bpy.ops.render.render(write_still=True)
    print("RENDERED", name)
