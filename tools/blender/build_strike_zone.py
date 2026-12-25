"""Strike Zone art: sculpted bowling pin, pro bowling ball and beveled alley fixtures.

Run: blender -b -P tools/blender/build_strike_zone.py -- [only=pin|ball|alley] [preview=/tmp/strike]

Scene units are quarter metres, matching client/src/bowling/game.ts. Models are authored
with Z up; the glTF exporter turns Z up into the game's Y up. The pin stands on z = 0 and
is 1.52 tall, the ball is centred on the origin with radius 0.435, exactly like the
procedural shapes they replace, so every roll, fall and camera move stays the same.
"""
import math
import os
import sys
import tempfile

import bmesh
import bpy
import numpy as np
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


# ---------------------------------------------------------------- textures

TMP = tempfile.mkdtemp(prefix="strike-tex-")


def save_image(name, rgb, data=False, fmt="JPEG", quality=90):
    """Write an (h, w, 3) float array (row 0 = top) and load it back as a packed Blender image."""
    h, w = rgb.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    rgba = np.ones((h, w, 4), np.float32)
    rgba[..., :3] = np.clip(rgb[::-1], 0, 1)
    img.pixels.foreach_set(rgba.ravel())
    path = os.path.join(TMP, name + (".jpg" if fmt == "JPEG" else ".png"))
    img.filepath_raw = path
    img.file_format = fmt
    bpy.context.scene.render.image_settings.quality = quality
    img.save(quality=quality)
    bpy.data.images.remove(img)
    out = bpy.data.images.load(path)
    out.name = name
    if data:
        out.colorspace_settings.name = "Non-Color"
    return out


def value_noise(shape, cells, seed, tile=True):
    """Tileable bilinear value noise of (h, w) with cells=(cy, cx)."""
    h, w = shape
    cy, cx = cells
    g = np.random.default_rng(seed).random((cy, cx)).astype(np.float32)
    y = np.arange(h) * cy / h
    x = np.arange(w) * cx / w
    y0, x0 = y.astype(int), x.astype(int)
    fy, fx = y - y0, x - x0
    fy = (fy * fy * (3 - 2 * fy))[:, None]
    fx = (fx * fx * (3 - 2 * fx))[None, :]
    a = g[np.ix_(y0 % cy, x0 % cx)]
    b = g[np.ix_(y0 % cy, (x0 + 1) % cx)]
    c = g[np.ix_((y0 + 1) % cy, x0 % cx)]
    d = g[np.ix_((y0 + 1) % cy, (x0 + 1) % cx)]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def normal_from_height(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, 1, 0) - np.roll(height, -1, 0)) * strength
    n = np.stack([-dx, -dy, np.ones_like(height)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def textured(name, albedo, rough=0.3, normal=None, rough_map=None, metal=0.0, coat=0.0, coat_rough=0.05,
             emit_map=None, emit_power=1.0, normal_strength=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]

    def node(img):
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = img
        return t

    nt.links.new(node(albedo).outputs["Color"], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = coat_rough
    if rough_map is not None:
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(node(rough_map).outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], b.inputs["Roughness"])
    if normal is not None:
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_strength
        nt.links.new(node(normal).outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    if emit_map is not None:
        nt.links.new(node(emit_map).outputs["Color"], b.inputs["Emission Color"])
        b.inputs["Emission Strength"].default_value = emit_power
    return m


def wood_maps(w, h, boards, base, seed, spread=0.09, seam=0.45, gloss=0.16):
    """Edge-grain strip flooring running along the image's vertical axis. Returns albedo, normal, rough."""
    rng = np.random.default_rng(seed)
    bw = w / boards
    x = np.arange(w)
    board = np.minimum((x / bw).astype(int), boards - 1)
    albedo = np.zeros((h, w, 3), np.float32)
    height = np.zeros((h, w), np.float32)
    base = np.array(base, np.float32)
    warp = value_noise((h, w), (24, 24), seed + 1)
    fine = value_noise((h, w), (512, 256), seed + 2)
    figure = value_noise((h, w), (96, 12), seed + 3)
    yy = np.arange(h)[:, None]
    for i in range(boards):
        cols = np.where(board == i)[0]
        local = (cols - cols[0])[None, :] / max(1, len(cols))
        # Each board is built from random-length staves.
        cuts = np.sort(rng.integers(0, h, 3))
        stave = np.searchsorted(cuts, yy[:, 0], side="right") % 3
        tones = (rng.random(3) - 0.5) * 2 * spread
        warmth = (rng.random(3) - 0.5) * 0.05
        phase = rng.random(3) * 20
        freq = 3 + rng.random(3) * 7
        rings = np.sin((local * freq[stave][:, None] + warp[:, cols] * 4.0 + phase[stave][:, None]
                        + 0.35 * np.sin(yy / h * TAU * 3 + i)) * TAU)
        grain = np.maximum(rings, 0) ** 6
        tone = tones[stave][:, None] + (figure[:, cols] - 0.5) * 0.07 + (fine[:, cols] - 0.5) * 0.05 - grain * 0.075
        col = base[None, None, :] * (1 + tone[..., None])
        col[..., 0] += warmth[stave][:, None]
        col[..., 2] -= warmth[stave][:, None] * 0.5
        albedo[:, cols] = col
        height[:, cols] = -grain * 0.12 + fine[:, cols] * 0.08
        height[:, cols[0]] -= 0.8
        albedo[:, cols[0]] *= 1 - seam * 0.55
        albedo[:, cols[-1]] *= 1 + 0.04
        for c in cuts:
            albedo[c:c + 2, cols] *= 1 - seam * 0.7
            height[c:c + 2, cols] -= 0.7
    rough = gloss + (value_noise((h, w), (64, 32), seed + 4) - 0.5) * 0.1 + (fine - 0.5) * 0.06
    return albedo, normal_from_height(height, 0.9), np.repeat(rough[..., None], 3, 2)


# ---------------------------------------------------------------- pin

PIN = [(0, .118), (.006, .14), (.016, .152), (.03, .166), (.07, .181), (.13, .19), (.22, .222), (.34, .24),
       (.46, .24), (.59, .206), (.70, .162), (.78, .136), (.86, .112), (.92, .096), (1.0, .0945),
       (1.05, .095), (1.16, .115), (1.27, .164), (1.33, .169), (1.36, .168), (1.44, .14), (1.495, .09), (1.52, 0)]
BANDS = ((0.915, 0.968), (1.012, 1.065))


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


def smooth01(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def pin_maps():
    """Lacquered ivory over maple, twin crimson neck stripes, crown emblem, black base and baked AO."""
    w, h = 1024, 2048
    u = (np.arange(w) + 0.5) / w
    z = 1.52 * (1 - (np.arange(h) + 0.5) / h)
    U, Z = np.meshgrid(u, z)
    grain = value_noise((h, w), (10, 96), 5)
    fine = value_noise((h, w), (768, 384), 6)
    col = np.ones((h, w, 3), np.float32) * np.array((0.972, 0.945, 0.868), np.float32)
    col *= (1 - 0.035 * smooth01(0.45, 0.8, grain) + 0.014 * (fine - 0.5))[..., None]
    red = np.array((0.80, 0.035, 0.07), np.float32)
    gold = np.array((0.92, 0.66, 0.22), np.float32)
    navy = np.array((0.07, 0.08, 0.22), np.float32)

    def paint(mask, c):
        col[...] = col * (1 - mask[..., None]) + c * mask[..., None]

    for a, b in BANDS:
        paint(smooth01(a - 0.002, a + 0.002, Z) * (1 - smooth01(b - 0.002, b + 0.002, Z)), red)
        for edge in (a - 0.009, b + 0.009):
            paint(np.exp(-((Z - edge) / 0.0022) ** 2), gold)
    # Star-and-ring crest on the belly, repeated front and back.
    for centre in (0.25, 0.75):
        dx = ((U - centre + 0.5) % 1 - 0.5) * TAU * 0.235
        dz = Z - 0.47
        r = np.hypot(dx, dz)
        ang = np.arctan2(dx, dz)
        star = 0.062 * (0.55 + 0.45 * np.abs((ang / TAU * 5) % 1 - 0.5) * 2)
        paint(1 - smooth01(-0.002, 0.002, r - star), red)
        paint(np.exp(-((r - 0.083) / 0.0038) ** 2), navy)
        paint(np.exp(-((r - 0.096) / 0.0022) ** 2), gold)
    # Scuffed rubber base ring.
    paint(1 - smooth01(0.026, 0.032, Z), np.array((0.055, 0.05, 0.06), np.float32))
    paint(np.exp(-((Z - 0.04) / 0.0028) ** 2), gold)
    # Baked ambient occlusion: under the belly, inside the neck and beneath the head.
    ao = (1 - 0.30 * np.exp(-((Z - 0.02) / 0.09) ** 2) - 0.14 * np.exp(-((Z - 1.0) / 0.13) ** 2)
          - 0.09 * np.exp(-((Z - 1.16) / 0.05) ** 2))
    col *= ao[..., None]
    rough = 0.13 + 0.08 * value_noise((h, w), (64, 48), 9) + 0.5 * (1 - smooth01(0.028, 0.034, Z))
    return (save_image("pin_albedo", col, quality=92),
            save_image("pin_rough", np.repeat(rough[::4, ::2, None], 3, 2), data=True, quality=80))


def build_pin():
    clear()
    albedo, rough = pin_maps()
    coat = textured("PinLacquer", albedo, rough=0.16, rough_map=rough, coat=1.0, coat_rough=0.03)
    zs = sorted(set([round(i * 0.012, 5) for i in range(int(1.52 / 0.012) + 1)] + [0.003, 0.008, 1.5, 1.51, 1.516, 1.52]))
    profile = [(0.0, 0.0)] + [(z, max(pin_radius(z), 0.0)) for z in zs if z < 1.52] + [(1.52, 0.0)]
    segments = 72
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    rings = [[bm.verts.new((math.cos(TAU * i / segments) * r, math.sin(TAU * i / segments) * r, z))
              for i in range(segments)] if r > 1e-5 else [bm.verts.new((0, 0, z))] for z, r in profile]
    for k in range(len(rings) - 1):
        a, b = rings[k], rings[k + 1]
        va, vb = profile[k][0] / 1.52, profile[k + 1][0] / 1.52
        for i in range(segments):
            j = (i + 1) % segments
            u0, u1 = i / segments, (i + 1) / segments
            if len(a) == 1:
                corners = [(a[0], (u0 + u1) / 2, va), (b[j], u1, vb), (b[i], u0, vb)]
            elif len(b) == 1:
                corners = [(a[i], u0, va), (a[j], u1, va), (b[0], (u0 + u1) / 2, vb)]
            else:
                corners = [(a[i], u0, va), (a[j], u1, va), (b[j], u1, vb), (b[i], u0, vb)]
            f = bm.faces.new([c[0] for c in corners])
            for loop, c in zip(f.loops, corners):
                loop[uv].uv = (c[1], c[2])
    link("Pin", bm, [coat], angle=50)


# ---------------------------------------------------------------- ball

BALL_R = 0.435


def fbm3(p, seed, octaves=4):
    """Smooth 3D value noise over points (..., 3); seamless on the sphere."""
    rng = np.random.default_rng(seed)
    table = rng.random(4096).astype(np.float32)
    total, amp, norm = 0, 1.0, 0
    for o in range(octaves):
        q = p * (2 ** o) + 31.7 * o
        i = np.floor(q).astype(np.int64)
        f = q - i
        f = f * f * (3 - 2 * f)
        acc = 0
        for cx in (0, 1):
            for cy in (0, 1):
                for cz in (0, 1):
                    key = ((i[..., 0] + cx) * 73856093 ^ (i[..., 1] + cy) * 19349663 ^ (i[..., 2] + cz) * 83492791) % 4096
                    weight = ((f[..., 0] if cx else 1 - f[..., 0]) * (f[..., 1] if cy else 1 - f[..., 1])
                              * (f[..., 2] if cz else 1 - f[..., 2]))
                    acc = acc + table[key] * weight
        total = total + acc * amp
        norm += amp
        amp *= 0.5
    return (total / norm).astype(np.float32)


def ball_maps():
    """Swirled pearlescent resin. Kept neutral so the player's colour tints it."""
    w, h = 2048, 1024
    lon = (np.arange(w) + 0.5) / w * TAU
    lat = (0.5 - (np.arange(h) + 0.5) / h) * math.pi
    LON, LAT = np.meshgrid(lon, lat)
    # Matches Blender's UV sphere: u runs around Z, v from the south pole.
    P = np.stack([np.cos(LAT) * np.cos(LON), np.cos(LAT) * np.sin(LON), np.sin(LAT)], -1)
    warp = np.stack([fbm3(P * 1.6, 11), fbm3(P * 1.6 + 7.3, 12), fbm3(P * 1.6 + 13.1, 13)], -1) - 0.5
    Q = P * 1.5 + warp * 3.6
    a = fbm3(Q, 21, 5)
    b = fbm3(Q * 1.3 + warp * 2.0, 22, 5)
    tone = 0.40 + 0.56 * smooth01(0.36, 0.66, a)
    vein = np.exp(-((b - 0.5) / 0.022) ** 2) * smooth01(0.4, 0.62, a)
    dark = np.exp(-((b - 0.62) / 0.035) ** 2)
    tone = tone * (1 - 0.5 * dark)
    flake = np.random.default_rng(3).random((h, w)).astype(np.float32)
    tone += (flake > 0.992) * 0.35 + (fbm3(P * 40, 31, 2) - 0.5) * 0.12
    col = np.repeat(tone[..., None], 3, 2)
    col = col * (1 - vein[..., None] * 0.8) + np.array((1.0, 0.97, 0.99), np.float32) * vein[..., None] * 0.8
    # Track flare: a faint ring of lane oil picked up by the roll.
    axis = np.array((0.93, 0.1, 0.35))
    axis /= np.linalg.norm(axis)
    d = P @ axis
    track = np.exp(-((d - 0.30) / 0.02) ** 2) + np.exp(-((d - 0.38) / 0.012) ** 2) * 0.7
    rough = 0.10 + 0.12 * fbm3(P * 9, 41, 3) - 0.07 * track + (flake > 0.985) * 0.12
    col *= (1 - 0.05 * track)[..., None]
    return (save_image("ball_albedo", col, quality=90),
            save_image("ball_rough", np.repeat(np.clip(rough, 0.03, 1)[::2, ::2, None], 3, 2), data=True, quality=80))


def build_ball():
    clear()
    albedo, rough = ball_maps()
    shell = textured("BallShell", albedo, rough=0.12, rough_map=rough, metal=0.18, coat=1.0, coat_rough=0.015)
    hole = mat("BallHole", (0.008, 0.006, 0.012), 0.6)
    chamfer = mat("BallBevel", (0.035, 0.03, 0.045), 0.2, coat=1.0)
    grip = mat("BallGrip", (0.028, 0.03, 0.038), 0.45)
    thumb = mat("BallSlug", (0.02, 0.018, 0.025), 0.3, coat=0.6)
    logo = mat("BallLogo", (0.95, 0.66, 0.24), 0.2, 1.0, coat=1.0)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=96, v_segments=64, radius=BALL_R)
    uv = bm.loops.layers.uv.new("UVMap")
    for face in bm.faces:
        angles = [(math.atan2(l.vert.co.y, l.vert.co.x) / TAU) % 1 for l in face.loops]
        anchor = next(a for a, l in zip(angles, face.loops) if math.hypot(l.vert.co.x, l.vert.co.y) > 1e-5)
        for a, loop in zip(angles, face.loops):
            if math.hypot(loop.vert.co.x, loop.vert.co.y) <= 1e-5:
                a = anchor
            a += 1 if a - anchor < -0.5 else -1 if a - anchor > 0.5 else 0
            loop[uv].uv = (a, 0.5 + math.asin(max(-1, min(1, loop.vert.co.z / BALL_R))) / math.pi)
    ball = link("Ball", bm, [shell])

    # glTF export_yup maps Blender (x, y, z) to (x, z, -y): holes on Blender -Y face the bowler.
    holes = [(-0.115, 0.19, 0.050, grip), (0.045, 0.222, 0.050, grip), (0.028, 0.012, 0.064, thumb)]
    for hx, hy, hr, insert in holes:
        surf = Vector((hx, -math.sqrt(max(1e-6, BALL_R ** 2 - hx * hx - hy * hy)), hy))
        normal = surf.normalized()
        quat = normal.to_track_quat("Z", "Y")
        depth = 0.13
        cutter = cylinder("cut", hr, depth * 2, hole, segments=40)
        cutter.location = surf
        cutter.rotation_euler = quat.to_euler()
        mod = ball.modifiers.new("hole", "BOOLEAN")
        mod.operation = "DIFFERENCE"
        mod.object = cutter
        mod.solver = "EXACT"
        bpy.context.view_layer.objects.active = ball
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter)
        inset = math.sqrt(BALL_R ** 2 - hr * hr)
        # Polished bevel around the drilling, then the soft fingertip insert just inside it.
        torus("Bevel", hr * 1.0, 0.0045, chamfer, location=normal * (inset - 0.001), rotation=quat.to_euler(), seg=48, sides=10)
        torus("Insert", hr * 0.84, hr * 0.15, insert, location=normal * (inset - 0.022), rotation=quat.to_euler(), seg=40, sides=10)
        cylinder("Floor", hr * 0.99, 0.006, hole, location=normal * (inset - 0.1), rotation=quat.to_euler(), segments=28)

    # Gold diamond crest above the grip.
    def on_sphere(x, z, lift):
        v = Vector((x, -math.sqrt(max(1e-6, BALL_R ** 2 - x * x - z * z)), z))
        return v.normalized() * (BALL_R + lift)

    for scale, width in ((1.0, 0.008), (0.56, 0.006)):
        corners = [(0, 0.085), (0.075, 0), (0, -0.085), (-0.075, 0)]
        bm = bmesh.new()
        outer, inner = [], []
        for i in range(4):
            ax, az = corners[i]
            bx, bz = corners[(i + 1) % 4]
            for s in range(8):
                t = s / 8
                x, z = (ax + (bx - ax) * t) * scale, (az + (bz - az) * t) * scale
                k = 1 - width / (0.08 * scale)
                outer.append(bm.verts.new(on_sphere(-0.03 + x, -0.19 + z, 0.0016)))
                inner.append(bm.verts.new(on_sphere(-0.03 + x * k, -0.19 + z * k, 0.0016)))
        for i in range(len(outer)):
            j = (i + 1) % len(outer)
            bm.faces.new((outer[i], outer[j], inner[j], inner[i]))
        link("Crest", bm, [logo])


# ---------------------------------------------------------------- alley fixtures
# Authored in Blender space: three.js (x, y, z) == Blender (x, -z, y).

LANES = (-2, -1, 0, 1, 2)
PIN_SPOTS = None


def quad(name, corners, uvs, material):
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    face = bm.faces.new([bm.verts.new(c) for c in corners])
    for loop, t in zip(face.loops, uvs):
        loop[uv].uv = t
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


def floor_quad(name, x0, x1, z0, z1, y, material, u=(0, 1), v=(0, 1)):
    """Horizontal rectangle given in three.js coordinates, facing up."""
    return quad(name, [(x0, -z1, y), (x1, -z1, y), (x1, -z0, y), (x0, -z0, y)],
                [(u[0], v[0]), (u[1], v[0]), (u[1], v[1]), (u[0], v[1])], material)


def wall_quad(name, x0, x1, y0, y1, z, material, u=(0, 1), v=(0, 1)):
    """Vertical rectangle facing the bowler (+z in three.js)."""
    return quad(name, [(x0, -z, y0), (x1, -z, y0), (x1, -z, y1), (x0, -z, y1)],
                [(u[0], v[0]), (u[1], v[0]), (u[1], v[1]), (u[0], v[1])], material)


def box_uv(o, scale=1.0):
    me = o.data
    layer = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    off = o.location
    for poly in me.polygons:
        n = poly.normal
        axis = max(range(3), key=lambda k: abs(n[k]))
        keep = [k for k in range(3) if k != axis]
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co + off
            layer.data[li].uv = (co[keep[0]] * scale, co[keep[1]] * scale)
    return o


def box3(name, size, material, at, bevel=0.03, segments=2, uv=None):
    """Rounded box with size and centre in three.js coordinates."""
    o = rounded_box(name, (size[0], size[2], size[1]), material, (at[0], -at[2], at[1]),
                    bevel=min(bevel, min(size) * 0.45), segments=segments)
    if uv:
        box_uv(o, uv)
    return o


def gutter(x, z0, z1, side, material):
    """A real half-round channel between |dx| 0.44 either side of x."""
    bm = bmesh.new()
    n = 16
    rows = []
    for z in (z0, z1):
        rows.append([bm.verts.new((x + math.cos(math.pi * (1 + i / n)) * 0.44, -z,
                                   0.0 + math.sin(math.pi * (1 + i / n)) * 0.31)) for i in range(n + 1)])
    for i in range(n):
        bm.faces.new((rows[0][i], rows[0][i + 1], rows[1][i + 1], rows[1][i]))
    mesh = bpy.data.meshes.new("Gutter")
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    mesh.shade_smooth()
    if mesh.polygons[0].normal.z < 0:
        mesh.flip_normals()
    o = bpy.data.objects.new("Gutter", mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


# ---- painted surfaces

def canvas(w, h, color):
    return np.ones((h, w, 3), np.float32) * np.array(color, np.float32)


def stroke(img, pts, color, width, glow=0.0):
    """Anti-aliased polyline with optional neon halo. pts are pixel (x, y)."""
    h, w, _ = img.shape
    pad = int(width + glow * 3) + 2
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    x0, x1 = max(0, int(min(xs)) - pad), min(w, int(max(xs)) + pad)
    y0, y1 = max(0, int(min(ys)) - pad), min(h, int(max(ys)) + pad)
    if x0 >= x1 or y0 >= y1:
        return
    X, Y = np.meshgrid(np.arange(x0, x1, dtype=np.float32), np.arange(y0, y1, dtype=np.float32))
    dist = np.full(X.shape, 1e9, np.float32)
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        dx, dy = bx - ax, by - ay
        t = np.clip(((X - ax) * dx + (Y - ay) * dy) / max(1e-6, dx * dx + dy * dy), 0, 1)
        dist = np.minimum(dist, np.hypot(X - ax - dx * t, Y - ay - dy * t))
    c = np.array(color, np.float32)
    region = img[y0:y1, x0:x1]
    if glow:
        halo = np.exp(-(dist / glow) ** 1.4) * 0.55
        region += c * halo[..., None]
    core = np.clip(width / 2 - dist + 0.5, 0, 1)[..., None]
    hot = c * 0.6 + 0.4
    region[...] = region * (1 - core) + hot * core


def ring_pts(cx, cy, r, a0=0.0, a1=TAU, n=48):
    return [(cx + math.cos(a0 + (a1 - a0) * i / n) * r, cy + math.sin(a0 + (a1 - a0) * i / n) * r) for i in range(n + 1)]


def pin_outline(cx, cy, height, tilt):
    pts = [(pin_radius(z), z) for z in [1.52 * i / 60 for i in range(61)]]
    loop = pts + [(-r, z) for r, z in reversed(pts)] + [pts[0]]
    k = height / 1.52
    c, s = math.cos(tilt), math.sin(tilt)
    return [(cx + (x * c - (z - 0.76) * s) * k, cy - (x * s + (z - 0.76) * c) * k) for x, z in loop]


def star_pts(cx, cy, r):
    return [(cx + math.sin(TAU * i / 10) * r * (1 if i % 2 == 0 else 0.42),
             cy - math.cos(TAU * i / 10) * r * (1 if i % 2 == 0 else 0.42)) for i in range(11)]


def mural_map():
    """Neon action signs: a ball tearing into flying pins, repeated above each lane."""
    w, h = 4096, 384
    img = canvas(w, h, (0.032, 0.02, 0.082))
    img += np.array((0.05, 0.0, 0.09), np.float32) * np.linspace(0, 1, h)[:, None, None]
    cyan, pink, gold, violet = (0.1, 0.85, 1.0), (1.0, 0.2, 0.65), (1.0, 0.72, 0.18), (0.55, 0.3, 1.0)
    stroke(img, [(0, 24), (w, 24)], violet, 5, 9)
    stroke(img, [(0, h - 24), (w, h - 24)], cyan, 5, 9)
    for i in range(5):
        cx = w * (i + 0.5) / 5
        a, b = (cyan, pink) if i % 2 == 0 else (pink, cyan)
        bx, by = cx - 135, 232
        stroke(img, ring_pts(bx, by, 84), a, 9, 13)
        stroke(img, ring_pts(bx, by, 62, math.pi * 1.05, math.pi * 1.55), a, 5, 7)
        for hx, hy in ((14, -34), (42, -22), (24, -2)):
            stroke(img, ring_pts(bx + hx, by + hy, 9, n=20), (1.0, 0.95, 0.9), 5, 4)
        for j, (dy, reach, c) in enumerate(((-52, 150, gold), (-6, 215, violet), (40, 165, gold))):
            stroke(img, [(bx - 105 - reach, by + dy + 26), (bx - 105, by + dy)], c, 7, 10)
        stroke(img, pin_outline(cx + 55, 190, 215, -0.55), b, 7, 11)
        stroke(img, pin_outline(cx + 178, 140, 170, -1.15), gold, 6, 10)
        stroke(img, pin_outline(cx + 165, 275, 160, -1.95), b, 6, 10)
        for sx, sy, r in ((-20, 75, 30), (290, 205, 22), (-310, 95, 18), (330, 80, 34)):
            stroke(img, star_pts(cx + sx, sy, r), gold, 4, 7)
    return save_image("mural", img)


def screen_map():
    w, h = 512, 288
    img = canvas(w, h, (0.02, 0.05, 0.12))
    img += np.array((0.04, 0.02, 0.1), np.float32) * np.linspace(0, 1, w)[None, :, None]
    cyan, gold, pink = (0.15, 0.85, 1.0), (1.0, 0.75, 0.2), (1.0, 0.3, 0.7)
    stroke(img, [(16, 14), (496, 14), (496, 274), (16, 274), (16, 14)], cyan, 4, 5)
    stroke(img, pin_outline(80, 80, 92, 0), gold, 5, 6)
    stroke(img, ring_pts(150, 98, 28), pink, 6, 7)
    for i, v in enumerate((0.9, 0.55, 0.72)):
        stroke(img, [(205, 52 + i * 34), (205 + 270 * v, 52 + i * 34)], (cyan, gold, pink)[i], 13, 5)
    for i in range(10):
        x = 32 + i * 45
        stroke(img, [(x, 160), (x + 38, 160), (x + 38, 250), (x, 250), (x, 160)], (0.3, 0.45, 0.8), 2)
        stroke(img, [(x + 9, 182), (x + 29, 202)], (0.9, 0.95, 1.0), 4)
        stroke(img, [(x + 29, 182), (x + 9, 202)], (0.9, 0.95, 1.0), 4)
        stroke(img, [(x + 8, 232), (x + 8 + 22 * ((i * 7 % 10) / 10 + 0.2), 232)], gold, 8)
    return save_image("screen", img)


def carpet_map():
    s = 1024
    img = canvas(s, s, (0.035, 0.028, 0.085))
    pile = value_noise((s, s), (512, 512), 51)
    img *= (0.75 + 0.5 * pile)[..., None]
    rng = np.random.default_rng(52)
    colors = [(0.1, 0.65, 0.85), (0.85, 0.18, 0.55), (0.9, 0.62, 0.15), (0.45, 0.25, 0.85)]
    for i in range(130):
        x, y = rng.integers(40, s - 40, 2)
        c = colors[i % 4]
        kind = i % 3
        if kind == 0:
            pts = [(x + k * 9, y + math.sin(k * 1.4) * 12) for k in range(7)]
        elif kind == 1:
            pts = [(x, y - 18), (x + 16, y + 11), (x - 16, y + 11), (x, y - 18)]
        else:
            pts = ring_pts(x, y, 13, n=20)
        stroke(img, pts, tuple(v * 0.75 for v in c), 5)
    img *= (0.82 + 0.36 * pile)[..., None]
    return save_image("carpet", img, quality=85)


def build_alley():
    clear()
    dark = mat("AlleyDark", (0.014, 0.012, 0.028), 0.38, 0.3, coat=0.5)
    panel = mat("AlleyPanel", (0.045, 0.03, 0.095), 0.32, 0.2, coat=0.6)
    wall = mat("AlleyWall", (0.012, 0.01, 0.026), 0.85)
    chrome = mat("AlleyChrome", (0.78, 0.8, 0.86), 0.12, 1.0)
    gold = mat("AlleyGold", (0.95, 0.62, 0.2), 0.2, 1.0)
    rubber = mat("AlleyRubber", (0.016, 0.016, 0.02), 0.75)
    channel = mat("GutterSatin", (0.02, 0.022, 0.035), 0.2, 0.55, coat=0.8)
    cyan = mat("AlleyCyan", (0.02, 0.3, 0.42), 0.3, emit=(0.08, 0.75, 1.0), power=2.4)
    violet = mat("AlleyViolet", (0.2, 0.06, 0.5), 0.3, emit=(0.45, 0.14, 1.0), power=2.8)
    warm = mat("AlleyWarm", (0.9, 0.7, 0.45), 0.3, emit=(1.0, 0.74, 0.44), power=3.0)
    amber = mat("AlleyAmber", (0.5, 0.25, 0.05), 0.3, emit=(1.0, 0.48, 0.1), power=1.6)
    seat = mat("AlleySeat", (0.14, 0.025, 0.2), 0.42, coat=0.35)
    inlay = mat("LaneInlay", (0.06, 0.008, 0.003), 0.45, coat=0.25)
    ball_a = mat("AlleyBallA", (0.16, 0.015, 0.35), 0.08, 0.2, coat=1.0)
    ball_b = mat("AlleyBallB", (0.0, 0.2, 0.36), 0.08, 0.2, coat=1.0)
    ball_c = mat("AlleyBallC", (0.42, 0.01, 0.06), 0.08, 0.2, coat=1.0)

    a, n, r = wood_maps(1024, 2048, 39, (0.79, 0.555, 0.29), 71, spread=0.075, seam=0.36, gloss=0.17)
    lane_wood = textured("LaneWood", save_image("lane_albedo", a, quality=88), rough=0.17,
                         normal=save_image("lane_normal", n, data=True, quality=88),
                         rough_map=save_image("lane_rough", r[::4, ::2], data=True, quality=80), coat=1.0, coat_rough=0.06,
                         normal_strength=0.35)
    a, n, r = wood_maps(1024, 1024, 8, (0.235, 0.115, 0.062), 91, spread=0.16, seam=0.5, gloss=0.34)
    walnut = textured("Walnut", save_image("walnut_albedo", a, quality=86), rough=0.34,
                      normal=save_image("walnut_normal", n, data=True, quality=86), coat=0.6, coat_rough=0.12,
                      normal_strength=0.6)
    mural = mural_map()
    mural_mat = textured("Mural", mural, rough=0.6, emit_map=mural, emit_power=1.15)
    screen = screen_map()
    screen_mat = textured("Screen", screen, rough=0.1, emit_map=screen, emit_power=1.1, coat=1.0)
    carpet = textured("Carpet", carpet_map(), rough=0.95)

    for i, lane in enumerate(LANES):
        x0 = lane * 6.25
        accent = cyan if lane % 2 == 0 else violet
        v0 = i * 0.37
        floor_quad("Lane", x0 - 2.14, x0 + 2.14, -5.0, 86.0, 0.0, lane_wood, v=(v0, v0 + 91 / 16))
        for side in (-1, 1):
            gx = x0 + side * 2.58
            gutter(gx, -5.0, 72.6, side, channel)
            floor_quad("ApproachFill", gx - 0.44, gx + 0.44, 72.6, 86.0, 0.0, lane_wood, u=(0, 0.2), v=(0, 14 / 16))
            for edge in (-0.44, 0.44):
                box3("GutterLip", (0.035, 0.03, 77.6), chrome, (gx + edge, 0.004, 33.8), bevel=0.012, segments=1)
        # Foul line, its sensor posts, lane arrows, rangefinder and approach dots, and pin spots.
        box3("FoulLine", (4.28, 0.012, 0.11), rubber, (x0, 0.004, 72.6), bevel=0.004, segments=1)
        for k in range(-3, 4):
            z = 52 + abs(k) * 1.25
            quad("Arrow", [(x0 + k * 0.52, -(z - 0.62), 0.004), (x0 + k * 0.52 - 0.115, -(z + 0.42), 0.004),
                           (x0 + k * 0.52 + 0.115, -(z + 0.42), 0.004)], [(0, 0), (1, 0), (0, 1)], inlay)
        for k in (-4, -3, -2, -1.4, -0.7, 0.7, 1.4, 2, 3, 4):
            cylinder("Dot", 0.052, 0.006, inlay, (x0 + k * 0.45, -63.5, 0.001), segments=20)
        for z in (76.5, 82.0):
            for k in range(-3, 4):
                cylinder("ApproachDot", 0.06, 0.006, inlay, (x0 + k * 0.52, -z, 0.001), segments=20)
        for row in range(4):
            for k in range(row + 1):
                cylinder("PinSpot", 0.11, 0.004, rubber, (x0 + (k - row / 2) * 1.2, row * 1.04, 0.0012), segments=28)

        # Divider capping with a neon pinstripe along the right of every lane (and left of the first).
        caps = [x0 + 3.125] + ([x0 - 3.125] if lane == -2 else [])
        for cx in caps:
            box3("Capping", (0.2, 0.2, 71.0), dark, (cx, 0.02, 31.0), bevel=0.06)
            box3("CappingChrome", (0.075, 0.025, 71.0), chrome, (cx, 0.128, 31.0), bevel=0.01)
            box3("CappingNeon", (0.022, 0.014, 70.6), accent, (cx, 0.146, 31.0), bevel=0.005, segments=1)

        # Ball return: glossy sculpted hood with a recessed tray holding two house balls.
        rx = x0 + 3.125
        box3("ReturnPlinth", (0.66, 0.14, 3.9), dark, (rx, 0.07, 67.0), bevel=0.04)
        box3("ReturnHood", (0.74, 0.56, 1.5), panel, (rx, 0.4, 65.7), bevel=0.27, segments=6)
        box3("ReturnTrim", (0.76, 0.04, 1.3), gold, (rx, 0.3, 65.7), bevel=0.012)
        torus("ReturnMouth", 0.21, 0.035, chrome, location=(rx, -66.47, 0.4), rotation=(math.radians(90), 0, 0), seg=40, sides=10)
        torus("ReturnGlow", 0.16, 0.016, accent, location=(rx, -66.46, 0.4), rotation=(math.radians(90), 0, 0), seg=36, sides=6)
        for s in (-1, 1):
            cylinder("TrayRail", 0.035, 2.3, chrome, (rx + s * 0.25, -67.7, 0.36), rotation=(math.radians(90), 0, 0), segments=16)
            cylinder("TrayPost", 0.028, 0.3, chrome, (rx + s * 0.25, -68.8, 0.21), segments=12)
        for j, ball_mat in enumerate((ball_a, ball_b) if lane % 2 == 0 else (ball_c, ball_a)):
            bm = bmesh.new()
            bmesh.ops.create_uvsphere(bm, u_segments=40, v_segments=24, radius=0.3)
            b = link("TrayBall", bm, [ball_mat])
            b.location = (rx, -(67.35 + j * 0.7), 0.55)

        # Pin deck side walls: padded kickbacks with chrome edges and a neon reveal.
        for s in (-1, 1):
            kx = x0 + s * 2.99
            box3("Kickback", (0.14, 1.25, 5.4), panel, (kx, 0.62, -2.4), bevel=0.05)
            box3("KickbackPad", (0.05, 0.85, 4.9), rubber, (kx - s * 0.085, 0.55, -2.4), bevel=0.02)
            box3("KickbackEdge", (0.17, 0.045, 5.45), chrome, (kx, 1.27, -2.4), bevel=0.015)
            box3("KickbackNeon", (0.02, 0.025, 4.9), accent, (kx - s * 0.085, 1.1, -2.4), bevel=0.006, segments=1)
            cylinder("KickbackPost", 0.055, 1.3, chrome, (kx, -0.32, 0.65), segments=20)

        # Pit and pleated curtain behind the pins.
        floor_quad("PitFloor", x0 - 3.0, x0 + 3.0, -7.4, -5.0, -0.45, rubber)
        bm = bmesh.new()
        folds = 72
        lower = [bm.verts.new((x0 - 2.95 + 5.9 * k / folds, 5.55 - 0.07 * math.sin(k / folds * TAU * 12), -0.45)) for k in range(folds + 1)]
        upper = [bm.verts.new((v.co.x, v.co.y, 2.22)) for v in lower]
        for k in range(folds):
            bm.faces.new((lower[k], lower[k + 1], upper[k + 1], upper[k]))
        link("Curtain", bm, [wall], angle=80)
        cylinder("SweepBar", 0.055, 5.1, chrome, (x0, 4.9, 2.02), rotation=(0, math.radians(90), 0), segments=20)
        for s in (-1, 1):
            box3("SweepArm", (0.09, 0.5, 0.09), chrome, (x0 + s * 2.4, 2.22, -4.9), bevel=0.025)
            # Masking unit pilasters between lanes.
            box3("Pilaster", (0.3, 5.9, 0.5), dark, (x0 + s * 3.125, 2.5, -5.55), bevel=0.08)
            box3("PilasterChrome", (0.06, 3.0, 0.04), chrome, (x0 + s * 3.125, 3.73, -5.27), bevel=0.012)
        box3("PinsetterLamp", (4.6, 0.05, 0.06), warm, (x0, 2.17, -5.25), bevel=0.02)
        box3("MaskTrim", (5.95, 0.09, 0.12), gold, (x0, 2.23, -5.5), bevel=0.03)
        box3("MaskTop", (6.25, 0.18, 0.3), panel, (x0, 5.3, -5.6), bevel=0.06)
        box3("MaskNeon", (5.9, 0.035, 0.04), accent, (x0, 5.3, -5.43), bevel=0.012, segments=1)

        # Ceiling light troughs over each lane.
        for k in range(6):
            z = k * 14.0
            box3("Trough", (4.3, 0.16, 0.8), dark, (x0, 8.94, z), bevel=0.05)
            box3("Tube", (3.9, 0.06, 0.34), warm, (x0, 8.84, z), bevel=0.028)

    # Hanging score monitors over the dividers, clear of the ball's line in every camera.
    for cx in (-9.375, -3.125, 3.125, 9.375):
        box3("MonitorShell", (2.25, 1.36, 0.22), dark, (cx, 6.3, 33.0), bevel=0.09, segments=3)
        wall_quad("MonitorScreen", cx - 1.03, cx + 1.03, 5.73, 6.87, 33.125, screen_mat)
        box3("MonitorChin", (1.6, 0.035, 0.05), cyan, (cx, 5.64, 33.11), bevel=0.01, segments=1)
        for s in (-1, 1):
            cylinder("MonitorStem", 0.035, 2.1, chrome, (cx + s * 0.6, -33.0, 8.0), segments=12)

    # Back wall with the neon mural above the masking units.
    box3("BackWall", (38.0, 14.0, 0.6), wall, (0, 4.5, -8.2), bevel=0.02, segments=1)
    wall_quad("Mural", -16.0, 16.0, 5.45, 8.45, -5.75, mural_mat)
    box3("MuralFrame", (32.4, 0.1, 0.14), gold, (0, 8.52, -5.75), bevel=0.03)

    # Ceiling, cross beams and recessed cans.
    quad("Ceiling", [(-19, 8, 9.05), (19, 8, 9.05), (19, -90, 9.05), (-19, -90, 9.05)][::-1],
         [(0, 0), (1, 0), (1, 1), (0, 1)], wall)
    for k in range(10):
        z = -1 + k * 9.5
        box3("Beam", (37.0, 0.22, 0.45), panel, (0, 8.95, z + 3.0), bevel=0.07)
        for cx in (-12.5, -9.4, -3.1, 3.1, 9.4, 12.5):
            torus("CanRim", 0.19, 0.035, chrome, location=(cx, -(z + 6.0), 9.01), seg=24, sides=6)
            cylinder("CanLens", 0.17, 0.02, warm, (cx, -(z + 6.0), 9.03), segments=20)
    for x in (-17.0, 17.0, -6.25, 6.25):
        box3("Stringer", (0.3, 0.18, 96.0), panel, (x, 8.98, 40.0), bevel=0.05)

    # Side walls: fluted walnut slats, warm sconces, neon rails and columns.
    floor_quad("Floor", -19, 19, -8, 92, -0.62, wall)
    for s in (-1, 1):
        wx = s * 18.0
        box3("SideWall", (0.4, 10.0, 98.0), wall, (wx + s * 0.35, 4.0, 40.0), bevel=0.02, segments=1)
        k = 0
        while -5 + k * 0.62 < 88:
            z = -5 + k * 0.62
            box3("Slat", (0.2, 6.4, 0.38), walnut, (wx, 3.8, z), bevel=0.06, segments=1, uv=0.16)
            k += 1
        box3("WallRailLow", (0.32, 0.12, 96.0), gold, (wx - s * 0.04, 0.55, 40.0), bevel=0.03)
        box3("WallRailHigh", (0.32, 0.12, 96.0), gold, (wx - s * 0.04, 7.05, 40.0), bevel=0.03)
        box3("WallNeon", (0.05, 0.07, 96.0), cyan if s < 0 else violet, (wx - s * 0.2, 7.35, 40.0), bevel=0.02, segments=1)
        box3("SkirtGlow", (0.05, 0.05, 96.0), amber, (wx - s * 0.2, 0.34, 40.0), bevel=0.015, segments=1)
        for i in range(8):
            z = -2 + i * 11.0
            box3("Column", (0.55, 9.4, 0.9), dark, (s * 17.6, 4.2, z), bevel=0.14, segments=3)
            box3("ColumnCap", (0.62, 0.12, 0.98), gold, (s * 17.6, 8.2, z), bevel=0.04)
            box3("ColumnNeon", (0.07, 6.6, 0.1), cyan if s < 0 else violet, (s * 17.3, 4.0, z), bevel=0.028)
            box3("Sconce", (0.12, 1.5, 0.45), warm, (s * 17.82, 3.6, z + 5.5), bevel=0.055)
            box3("SconceCap", (0.26, 0.1, 0.6), gold, (s * 17.76, 4.42, z + 5.5), bevel=0.03)

        # Carpeted lounge beside the outside lanes.
        floor_quad("Lounge", min(s * 15.55, s * 18.0), max(s * 15.55, s * 18.0), -5, 92, -0.02, carpet, u=(0, 1.0), v=(0, 40))
        box3("LoungeEdge", (0.1, 0.14, 97.0), gold, (s * 15.52, 0.0, 43.0), bevel=0.03)
        for z in (28.0, 46.0, 66.0, 72.5):
            x = s * 17.0
            box3("SetteeBase", (1.3, 0.4, 5.0), dark, (x, 0.2, z), bevel=0.06)
            box3("SetteeSeat", (1.22, 0.26, 4.9), seat, (x - s * 0.05, 0.52, z), bevel=0.11, segments=3)
            box3("SetteeBack", (0.3, 1.1, 4.9), seat, (x + s * 0.55, 1.1, z), bevel=0.13, segments=3)
            box3("SetteeTrim", (0.05, 0.05, 5.02), gold, (x - s * 0.66, 0.42, z), bevel=0.015, segments=1)
        for z in (37.0, 56.0):
            x = s * 16.6
            box3("RackShelf", (1.0, 0.1, 4.2), walnut, (x, 0.95, z), bevel=0.03, uv=0.3)
            box3("RackLower", (1.0, 0.1, 4.2), walnut, (x, 0.32, z), bevel=0.03, uv=0.3)
            for e in (-1, 1):
                box3("RackLeg", (0.9, 1.0, 0.12), chrome, (x, 0.5, z + e * 2.0), bevel=0.03)
            for i in range(4):
                for level, yy in ((0, 1.3), (1, 0.66)):
                    bm = bmesh.new()
                    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=0.32)
                    b = link("RackBall", bm, [(ball_a, ball_b, ball_c)[(i + level) % 3]])
                    b.location = (x, -(z - 1.45 + i * 0.97), yy)

    # Overhead truss with spot fixtures.
    for z in (19.0, 47.0):
        box3("TrussBeam", (35.6, 0.34, 0.34), dark, (0, 8.45, z), bevel=0.1)
        for i in range(10):
            x = -14.06 + i * 3.125
            cylinder("TrussSpot", 0.24, 0.55, chrome, (x, -z, 8.05), rotation=(math.radians(25), 0, 0), segments=20, bevel=0.03)
            cylinder("TrussLens", 0.19, 0.04, warm, (x, -(z + 0.12), 7.8), rotation=(math.radians(25), 0, 0), segments=20)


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
    only = next((a.split("=", 1)[1] for a in args if a.startswith("only=")), None)
    for name, build, eye, target, lens in (
            ("pin", build_pin, (1.6, -2.4, 1.3), (0, 0, 0.76), 60),
            ("ball", build_ball, (0.7, -1.5, 0.8), (0, 0, 0), 55),
            ("alley", build_alley, (0, -86, 6), (0, -40, 1), 30)):
        if only and name != only:
            continue
        build()
        export("strike-zone-%s.glb" % name)
        if sheet:
            preview(sheet)
            shoot(bpy.context.scene.camera, eye, target, "%s_%s.png" % (sheet, name), lens)


main()
