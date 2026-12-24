"""Render the snow covered beam that hangs across the top of the Game Arena.

Run: blender -b -P tools/blender/build_winter_beam.py
One unit is 100 pixels of client/assets/winter/snow-beam.png.
"""
import math
import os
import random

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "winter", "snow-beam.png"))
W, H = 20.0, 4.34
TOP = H / 2
random.seed(12)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def mat(name, color, rough=0.6, metal=0.0, emit=None, power=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    return m


def wood():
    m = mat("wood", (0.2, 0.09, 0.035), 0.7)
    t = m.node_tree
    tex = t.nodes.new("ShaderNodeTexNoise")
    coord = t.nodes.new("ShaderNodeTexCoord")
    mapping = t.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (0.35, 9, 9)
    ramp = t.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[0].color = 0.35, (0.045, 0.018, 0.007, 1)
    ramp.color_ramp.elements[1].position, ramp.color_ramp.elements[1].color = 0.68, (0.24, 0.11, 0.04, 1)
    bump = t.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.8
    bump.inputs["Distance"].default_value = 0.12
    bsdf = t.nodes["Principled BSDF"]
    t.links.new(coord.outputs["Object"], mapping.inputs["Vector"])
    t.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
    t.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
    t.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    t.links.new(tex.outputs["Fac"], bump.inputs["Height"])
    t.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return m


WOOD = wood()
SNOW = mat("snow", (0.6, 0.68, 0.82), 0.5)
NEEDLES = [mat("needle%d" % i, c, 0.55) for i, c in enumerate(((0.012, 0.09, 0.035), (0.025, 0.15, 0.055), (0.05, 0.2, 0.09)))]
CORD = mat("cord", (0.45, 0.3, 0.1), 0.35, 1.0)
IRON = mat("iron", (0.025, 0.025, 0.03), 0.35, 0.9)
GLOW = mat("glow", (1.0, 0.55, 0.15), 0.4, emit=(1.0, 0.5, 0.12), power=4.0)
CONE = mat("cone", (0.17, 0.07, 0.025), 0.75)
RED = mat("red", (0.55, 0.015, 0.02), 0.12, 0.65)
GOLD = mat("gold", (0.9, 0.55, 0.1), 0.2, 1.0)
BLUE = mat("blue", (0.03, 0.16, 0.6), 0.12, 0.65)
SILVER = mat("silver", (0.7, 0.78, 0.9), 0.15, 1.0)


def add(name, bm, material, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    if smooth:
        mesh.shade_smooth()
    o = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(o)
    return o


def rod(a, b, r, material, segs=8, r2=None):
    a, b = Vector(a), Vector(b)
    d = b - a
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=r, radius2=r if r2 is None else r2, depth=d.length)
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    bmesh.ops.transform(bm, matrix=Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4(), verts=bm.verts)
    return add("rod", bm, material, segs > 6)


def ball(center, radius, material, scale=(1, 1, 1), lumpy=0.0):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=radius)
    for v in bm.verts:
        if lumpy:
            v.co *= 1 + noise.noise(v.co * 7 + Vector(center)) * lumpy
        v.co.x *= scale[0]
        v.co.y *= scale[1]
        v.co.z *= scale[2]
        v.co += Vector(center)
    return add("ball", bm, material)


# The log and the snow lying on it.
LOG_Z, LOG_R = TOP - 0.56, 0.25
rod((-11, 0, LOG_Z), (11, 0, LOG_Z), LOG_R, WOOD, 40)


def snow_cap():
    bm = bmesh.new()
    nx, na = 700, 24
    rings = []
    for i in range(nx + 1):
        x = -10.6 + 21.2 * i / nx
        lift = 0.2 + 0.11 * noise.noise(Vector((x * 1.3, 0.3, 0))) + 0.04 * noise.noise(Vector((x * 4.5, 2, 0)))
        drip = max(0.0, noise.noise(Vector((x * 3.1, 7, 0)))) * 0.3
        ring = []
        for k in range(na + 1):
            a = math.pi * k / na
            y = -math.cos(a) * (LOG_R + 0.05)
            front = max(0.0, 1 - k / 6) if k < 6 else 0.0
            z = LOG_Z + 0.08 + math.sin(a) * (LOG_R - 0.08 + lift) - front * (0.02 + drip)
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)
    for p, q in zip(rings, rings[1:]):
        for k in range(na):
            bm.faces.new((p[k], p[k + 1], q[k + 1], q[k]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    add("snowcap", bm, SNOW)


snow_cap()


def bough(start, direction, length, density=1.0):
    """A drooping pine twig: a brown stem carrying hundreds of needles."""
    start, direction = Vector(start), Vector(direction).normalized()
    points = []
    for i in range(9):
        t = i / 8
        points.append(start + direction * length * t + Vector((0, 0, -0.22 * length * t * t)))
    for a, b in zip(points, points[1:]):
        rod(a, b, 0.018, CONE, 5)
    meshes = [bmesh.new() for _ in NEEDLES]
    for i in range(int(420 * length * density)):
        t = random.random()
        seg = min(7, int(t * 8))
        p = points[seg].lerp(points[seg + 1], t * 8 - seg)
        forward = (points[seg + 1] - points[seg]).normalized()
        side = Vector((random.uniform(-1, 1), random.uniform(-1, 0.4), random.uniform(-1, 1))).normalized()
        d = (forward * 0.8 + side).normalized()
        reach = random.uniform(0.18, 0.36) * (1 - t * 0.35)
        across = d.cross(Vector((0, 1, 0))).normalized() * 0.016
        bm = meshes[random.randrange(3)]
        bm.faces.new([bm.verts.new(p + across), bm.verts.new(p - across), bm.verts.new(p + d * reach)])
    for bm, material in zip(meshes, NEEDLES):
        add("needles", bm, material, False)
    for i in range(int(5 * length)):
        p = points[random.randrange(1, 8)]
        ball(p + Vector((random.uniform(-0.05, 0.05), -0.12, 0.07)), random.uniform(0.045, 0.085), SNOW, (1.5, 1, 0.55), 0.35)


def pinecone(center, size):
    c = Vector(center)
    ball(c, size * 0.55, CONE, (1, 1, 1.5))
    for i in range(80):
        t = i / 79
        a = i * 2.39996
        r = size * 0.72 * math.sin(math.pi * (0.12 + t * 0.8))
        p = c + Vector((math.cos(a) * r, math.sin(a) * r, size * (0.85 - t * 1.7)))
        ball(p, size * 0.17, CONE, (1.1, 1.1, 0.6))
    ball(c + Vector((0, 0, size * 0.95)), size * 0.45, SNOW, (1.2, 1.2, 0.45), 0.25)


def bauble(x, z, radius, material):
    ball((x, -0.1, z), radius, material)
    rod((x, -0.1, z + radius * 0.92), (x, -0.1, z + radius * 1.25), radius * 0.28, GOLD, 16)


def lantern(x, z):
    w, h = 0.2, 0.44
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=(w * 1.5, w * 1.5, h), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(x, -0.1, z), verts=bm.verts)
    add("glass", bm, GLOW, False)
    for sx in (-1, 0, 1):
        rod((x + sx * w * 0.77, -0.1 - w * 0.78, z - h / 2), (x + sx * w * 0.77, -0.1 - w * 0.78, z + h / 2), 0.022 if sx else 0.012, IRON)
    for zz in (z - h / 2, z + h / 2):
        rod((x - w * 0.95, -0.1 - w * 0.78, zz), (x + w * 0.95, -0.1 - w * 0.78, zz), 0.035, IRON)
    rod((x, -0.1, z + h / 2), (x, -0.1, z + h / 2 + 0.2), w * 1.3, IRON, 4, 0.03)
    rod((x, -0.1, z - h / 2 - 0.08), (x, -0.1, z - h / 2), 0.06, IRON, 4, w)
    ball((x, -0.18, z + h / 2 + 0.13), 0.14, SNOW, (1.4, 1, 0.5), 0.3)
    light = bpy.data.lights.new("lamp", "POINT")
    light.color, light.energy, light.shadow_soft_size = (1.0, 0.55, 0.18), 14, 0.2
    o = bpy.data.objects.new("lamp", light)
    o.location = (x, -0.55, z)
    scene.collection.objects.link(o)


def star(x, z, radius, material):
    bm = bmesh.new()
    pts = []
    for i in range(10):
        a = math.pi / 2 + i * math.pi / 5
        r = radius if i % 2 == 0 else radius * 0.44
        pts.append(bm.verts.new((x + math.cos(a) * r, -0.1, z + math.sin(a) * r)))
    front = bm.verts.new((x, -0.1 - radius * 0.3, z))
    for i in range(10):
        bm.faces.new((pts[i], pts[(i + 1) % 10], front))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    add("star", bm, material, False)


# Pine swags tucked under the log, then the hanging decorations between them.
for x in [-9.6 + i * 2.4 for i in range(9)]:
    base = (x + random.uniform(-0.15, 0.15), -0.22, LOG_Z - 0.1)
    bough(base, (-1, 0, -0.28), random.uniform(0.85, 1.05))
    bough(base, (1, 0, -0.28), random.uniform(0.85, 1.05))
    bough(base, (random.uniform(-0.3, 0.3), 0, -1), 0.55)
    pinecone((base[0] - 0.14, -0.4, LOG_Z - 0.4), 0.14)
    pinecone((base[0] + 0.16, -0.35, LOG_Z - 0.3), 0.12)

kinds = ["lantern", "red", "star", "blue", "cone", "gold"]
for i in range(16):
    x = -9.0 + i * 1.2
    if i % 2 == 0:
        x += 0.0
    kind = kinds[i % len(kinds)]
    drop = [1.8, 1.2, 1.6, 2.0, 1.1, 1.45][(i * 5) % 6]
    z = LOG_Z - drop
    top = z + {"lantern": 0.42, "red": 0.3, "blue": 0.3, "gold": 0.27, "star": 0.3, "cone": 0.27}[kind]
    rod((x, -0.1, LOG_Z - 0.15), (x, -0.1, top), 0.018, CORD, 6)
    if kind == "lantern":
        lantern(x, z)
    elif kind == "star":
        star(x, z, 0.32, GOLD if i % 4 else SILVER)
    elif kind == "cone":
        pinecone((x, -0.1, z), 0.23)
    else:
        bauble(x, z, 0.23 if kind == "gold" else 0.26, {"red": RED, "blue": BLUE, "gold": GOLD}[kind])

camera = bpy.data.cameras.new("cam")
camera.type, camera.ortho_scale = "ORTHO", W
cam = bpy.data.objects.new("cam", camera)
cam.location, cam.rotation_euler = (0, -12, 0), (math.radians(90), 0, 0)
scene.collection.objects.link(cam)
scene.camera = cam
for name, energy, color, rot in (("key", 1.9, (1.0, 0.92, 0.82), (50, 0, -30)), ("fill", 1.1, (0.62, 0.75, 1.0), (70, 0, 50)), ("rim", 1.5, (0.8, 0.9, 1.0), (10, 0, 0))):
    sun = bpy.data.lights.new(name, "SUN")
    sun.energy, sun.color = energy, color
    o = bpy.data.objects.new(name, sun)
    o.rotation_euler = [math.radians(v) for v in rot]
    scene.collection.objects.link(o)
world = bpy.data.worlds.new("w")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.42, 0.48, 0.62, 1)
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
scene.world = world
scene.render.engine = "CYCLES"
scene.cycles.samples = 96
scene.render.film_transparent = True
scene.render.resolution_x, scene.render.resolution_y = 2000, 434
scene.view_settings.view_transform = "Standard"
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = OUT
bpy.ops.render.render(write_still=True)
print("BEAM_DONE")
