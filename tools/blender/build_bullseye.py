"""Bullseye flagship art: pub wall, walnut wainscot, mahogany dart cabinet with open chalk-slate
doors, championship sisal dartboard, spun-brass gooseneck lamp, sconces and tungsten darts.
Every texture (albedo, normal, roughness/metalness) is generated here and packed into the GLBs.

Run from the repo root:
  blender -b -P tools/blender/build_bullseye.py            (needs numpy + Pillow in Blender's Python)

Coordinates in this file are the game's: X right, Y up, +Z towards the player. The board face is
at z = 0 and the scoring radius is 1.6 units (client/src/BullseyeWorld.tsx BOARD_SCALE).
Material names are part of the game contract (Chalkboard, Flight*, LampGlow, ...).
"""
import math
import os
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(os.path.join(HERE, "..", "..", "client", "assets", "models"))
TEX = tempfile.mkdtemp(prefix="bullseye-tex-")
TAU = math.tau
S = 1.6                      # scoring radius on the wall
FACE_R = 1.135 * S           # sisal face radius
ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
# Ring radii as fractions of the scoring radius (match the scoring code and the previous board).
R_BULL, R_OUTER_BULL, R_IN0, R_IN1, R_OUT0, R_OUT1 = 0.045, 0.1, 0.555, 0.615, 0.94, 1.0

CAB_X, CAB_B, CAB_T = 2.64, -2.92, 2.76
DOOR_X0, DOOR_X1 = 2.70, 4.95
SLATE_X0, SLATE_X1, SLATE_B, SLATE_T = 2.93, 4.72, -0.72, 2.50
WALL_Z, FLOOR_Y, DADO_Y = -0.25, -3.2, -1.35

FONTS = "/usr/share/fonts/truetype"


def font_path(*names):
    for root, _, files in os.walk(FONTS):
        for name in names:
            if name in files:
                return os.path.join(root, name)
    raise SystemExit("missing font: %s" % (names,))


# ---------------------------------------------------------------------------------------------
# Procedural textures
# ---------------------------------------------------------------------------------------------

def noise(h, w, sx, sy, seed):
    """Seamless noise with features about sx by sy pixels, zero mean, unit variance."""
    rng = np.random.default_rng(seed)
    f = np.fft.rfft2(rng.standard_normal((h, w)))
    fy = np.fft.fftfreq(h)[:, None]
    fx = np.fft.rfftfreq(w)[None, :]
    f *= np.exp(-((fx * sx) ** 2 + (fy * sy) ** 2) * 4.0)
    f[0, 0] = 0
    out = np.fft.irfft2(f, s=(h, w))
    return (out / (out.std() + 1e-9)).astype(np.float32)


def rgb(hexcolor):
    return np.array([int(hexcolor[i:i + 2], 16) for i in (1, 3, 5)], np.float32) / 255.0


def mix(a, b, t):
    t = np.clip(t, 0, 1)[..., None]
    return a * (1 - t) + b * t


def smooth(lo, hi, v):
    t = np.clip((v - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def save(name, arr):
    path = os.path.join(TEX, name + ".png")
    Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path)
    img = bpy.data.images.load(path)
    img.name = name
    return img


def normal_map(name, height, strength):
    """Tangent-space normal map from a height field (rows top to bottom)."""
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * strength
    dy = (np.roll(height, 1, 0) - np.roll(height, -1, 0)) * 0.5 * strength
    n = np.stack([-dx, -dy, np.ones_like(height)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return save(name, n * 0.5 + 0.5)


def orm(name, rough, metal=0.0):
    a = np.ones(rough.shape + (3,), np.float32)
    a[..., 1] = rough
    a[..., 2] = metal
    return save(name, a)


def wood(h, w, seed, dark, mid, light, bands=9.0):
    """Hand-rubbed hardwood, grain running along x. Returns (albedo, height, rough)."""
    warp = noise(h, w, w * 0.22, h * 0.09, seed) * 0.55 + noise(h, w, w * 0.06, h * 0.03, seed + 1) * 0.12
    v = np.linspace(0, 1, h, endpoint=False, dtype=np.float32)[:, None]
    ring = np.sin(TAU * (v * bands + warp))
    figure = noise(h, w, w * 0.12, h * 0.012, seed + 2)
    fibre = noise(h, w, w * 0.035, 1.3, seed + 3)
    pore = noise(h, w, 9, 1.1, seed + 4)
    t = 0.5 + 0.2 * ring + 0.16 * figure + 0.07 * fibre
    col = mix(rgb(dark), rgb(mid), smooth(0.12, 0.58, t))
    col = mix(col, rgb(light), smooth(0.55, 0.96, t))
    pores = smooth(1.5, 2.6, pore)
    col = col * (1 - 0.08 * pores[..., None])
    height = fibre * 0.18 - pores * 0.22 + ring * 0.12
    rough = 0.30 + 0.05 * noise(h, w, 60, 40, seed + 5) + 0.06 * pores
    return col, height, rough


def radial_shadow(xx, yy, cx, cy, r, soft, amount):
    d = np.hypot(xx - cx, yy - cy)
    return 1 - amount * (1 - smooth(r - soft * 0.35, r + soft, d))


def rect_dist(xx, yy, x0, x1, y0, y1):
    dx = np.maximum(np.maximum(x0 - xx, xx - x1), 0)
    dy = np.maximum(np.maximum(y0 - yy, yy - y1), 0)
    return np.hypot(dx, dy)


def plane_grid(x0, x1, y0, y1, w, h):
    xs = x0 + (np.arange(w, dtype=np.float32) + 0.5) / w * (x1 - x0)
    ys = y1 - (np.arange(h, dtype=np.float32) + 0.5) / h * (y1 - y0)
    return np.meshgrid(xs, ys)


# ---------------------------------------------------------------------------------------------
# Materials
# ---------------------------------------------------------------------------------------------

def material(name, color=(1, 1, 1), rough=0.5, metal=0.0, albedo=None, normal=None, ormap=None,
             emit=None, emit_power=1.0, coat=0.0, normal_scale=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    if albedo:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = albedo
        nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
    if normal:
        normal.colorspace_settings.name = "Non-Color"
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = normal
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_scale
        nt.links.new(t.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    if ormap:
        ormap.colorspace_settings.name = "Non-Color"
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = ormap
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(t.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], b.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], b.inputs["Metallic"])
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = emit_power
    return m


def lin(hexcolor):
    return tuple(float(c) ** 2.2 for c in rgb(hexcolor))


# ---------------------------------------------------------------------------------------------
# Geometry helpers (game coordinates)
# ---------------------------------------------------------------------------------------------

def B(p):
    return Vector((p[0], -p[2], p[1]))


def obj(name, bm, mat, smooth_faces=True, sharp_angle=35.0):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(mat)
    if smooth_faces:
        for p in me.polygons:
            p.use_smooth = True
        me.set_sharp_from_angle(angle=math.radians(sharp_angle))
    return o


def set_uv(o, fn):
    """fn(game_point, game_normal) -> (u, v) for every face corner."""
    me = o.data
    uv = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    for p in me.polygons:
        n = (p.normal.x, p.normal.z, -p.normal.y)
        for li in p.loop_indices:
            c = me.vertices[me.loops[li].vertex_index].co
            uv.data[li].uv = fn((c.x, c.z, -c.y), n)


def box_map(o, scale, grain="x", offset=(0.0, 0.0)):
    def fn(p, n):
        ax = max(range(3), key=lambda k: abs(n[k]))
        a, b = [(p[2], p[1]), (p[0], p[2]), (p[0], p[1])][ax]
        if grain == "y":
            a, b = b, a
        return a * scale + offset[0], b * scale + offset[1]
    set_uv(o, fn)


def box(name, lo, hi, mat, bevel=0.012, segments=3, uv=0.5, grain="x", offset=(0.0, 0.0)):
    bm = bmesh.new()
    vs = [bm.verts.new(B((x, y, z))) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
    for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        bm.faces.new([vs[i] for i in f])
    if bevel > 0:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=segments, affect="EDGES",
                        profile=0.5, clamp_overlap=True)
    o = obj(name, bm, mat, sharp_angle=50)
    box_map(o, uv, grain, offset)
    return o


def quad(name, x0, x1, y0, y1, z, mat, uv01=True):
    bm = bmesh.new()
    vs = [bm.verts.new(B(p)) for p in ((x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z))]
    bm.faces.new(vs)
    o = obj(name, bm, mat, smooth_faces=False)
    set_uv(o, lambda p, n: ((p[0] - x0) / (x1 - x0), (p[1] - y0) / (y1 - y0)))
    return o


def moulding(name, x0, x1, y0, y1, profile, mat, uv=0.45):
    """Sweep a profile [(inset, z)] around a rectangle with true mitred corners."""
    objs = []
    for side in range(4):
        bm = bmesh.new()
        ends = []
        for end in (0, 1):
            ring = []
            for d, z in profile:
                corners = [(x0 + d, y0 + d), (x1 - d, y0 + d), (x1 - d, y1 - d), (x0 + d, y1 - d)]
                cx, cy = corners[(side + end) % 4]
                ring.append(bm.verts.new(B((cx, cy, z))))
            ends.append(ring)
        for i in range(len(profile) - 1):
            bm.faces.new((ends[0][i], ends[1][i], ends[1][i + 1], ends[0][i + 1]))
        o = obj(name, bm, mat, sharp_angle=40)
        horiz = side in (0, 2)
        set_uv(o, lambda p, n, horiz=horiz, side=side: (
            (p[0] if horiz else p[1]) * uv + side * 0.27, ((p[1] if horiz else p[0]) + p[2]) * uv * 1.6))
        objs.append(o)
    return objs


def lathe(name, center, profile, mat, segments=64, axis=(0, 0, 1), uv_u=1.0, uv_v=1.0, angle0=0.0):
    """Revolve [(radius, along)] around an axis through center (game coordinates)."""
    a = Vector(axis).normalized()
    ref = Vector((1, 0, 0)) if abs(a.x) < 0.9 else Vector((0, 1, 0))
    e1 = (ref - a * ref.dot(a)).normalized()
    e2 = a.cross(e1)
    c = Vector(center)
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new("UVMap")
    rings = []
    for r, t in profile:
        rings.append([bm.verts.new(B(c + a * t + (e1 * math.cos(TAU * i / segments + angle0) +
                                                   e2 * math.sin(TAU * i / segments + angle0)) * max(r, 1e-5)))
                      for i in range(segments)])
    length = 0.0
    lengths = [0.0]
    for (r0, t0), (r1, t1) in zip(profile, profile[1:]):
        length += math.hypot(r1 - r0, t1 - t0)
        lengths.append(length)
    for k in range(len(rings) - 1):
        for i in range(segments):
            j = (i + 1) % segments
            f = bm.faces.new((rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]))
            uvs = ((i, k), (i + 1, k), (i + 1, k + 1), (i, k + 1))
            for loop, (ui, vk) in zip(f.loops, uvs):
                loop[uvl].uv = (ui / segments * uv_u, lengths[vk] * uv_v)
    return obj(name, bm, mat, sharp_angle=38)


def torus(name, center, major, minor, mat, segments=192, sides=10, axis=(0, 0, 1)):
    prof = [(major + minor * math.cos(TAU * k / sides), minor * math.sin(TAU * k / sides)) for k in range(sides + 1)]
    return lathe(name, center, prof, mat, segments=segments, axis=axis, uv_u=8, uv_v=2)


def tube(name, pts, radius, mat, sides=14):
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new("UVMap")
    pts = [Vector(p) for p in pts]
    rings = []
    prev = None
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        if prev is None:
            ref = Vector((0, 1, 0)) if abs(t.y) < 0.9 else Vector((1, 0, 0))
            prev = (ref - t * ref.dot(t)).normalized()
        else:
            prev = (prev - t * prev.dot(t)).normalized()
        side = t.cross(prev)
        rings.append([bm.verts.new(B(p + (prev * math.cos(TAU * k / sides) + side * math.sin(TAU * k / sides)) * radius))
                      for k in range(sides)])
    for i in range(len(rings) - 1):
        for k in range(sides):
            j = (k + 1) % sides
            f = bm.faces.new((rings[i][k], rings[i][j], rings[i + 1][j], rings[i + 1][k]))
            for loop, uv in zip(f.loops, ((k, i), (k + 1, i), (k + 1, i + 1), (k, i + 1))):
                loop[uvl].uv = (uv[0] / sides, uv[1] * 0.2)
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    return obj(name, bm, mat, sharp_angle=50)


def sphere(name, center, radius, mat, segments=24, scale=(1, 1, 1)):
    n = segments // 2
    prof = [(radius * math.sin(math.pi * k / n), -radius * math.cos(math.pi * k / n)) for k in range(n + 1)]
    o = lathe(name, center, prof, mat, segments=segments, axis=(0, 0, 1))
    c = B(center)
    for v in o.data.vertices:
        d = v.co - c
        v.co = c + Vector((d.x * scale[0], d.y * scale[2], d.z * scale[1]))
    return o


# ---------------------------------------------------------------------------------------------
# Scene textures and materials
# ---------------------------------------------------------------------------------------------

def scene_materials():
    M = {}

    col, height, rough = wood(1024, 1024, 10, "#32130a", "#5c2714", "#834028", bands=7)
    M["mahogany"] = material("Mahogany", albedo=save("mahogany", col), normal=normal_map("mahogany_n", height, 1.1),
                             ormap=orm("mahogany_r", rough), coat=0.15)

    col, height, rough = wood(1024, 1024, 30, "#190b05", "#32180b", "#4c2813", bands=11)
    M["walnut"] = material("Walnut", albedo=save("walnut", col), normal=normal_map("walnut_n", height, 1.1),
                           ormap=orm("walnut_r", rough + 0.08))

    # Cabinet back panel: the same mahogany, book-matched, with the board's contact shadow baked in.
    w, h = 1024, 1056
    xx, yy = plane_grid(-2.46, 2.46, -2.74, 2.57, w, h)
    col, height, rough = wood(w, h, 50, "#2c0d05", "#54200f", "#7a351c", bands=6)
    col, height, rough = [np.rot90(a)[:h, :w] if a.shape[0] >= w and a.shape[1] >= h else a for a in (col, height, rough)]
    col, height, rough = wood(h, w, 50, "#230b05", "#451a0d", "#66301a", bands=6)
    half = col[:, : w // 2]
    col = np.concatenate([half, half[:, ::-1]], 1)
    ao = radial_shadow(xx, yy, 0.0, -0.09, FACE_R + 0.05, 0.42, 0.62)
    edge = np.minimum(np.minimum(xx + 2.448, 2.448 - xx), np.minimum(yy + 2.736, (2.56 - yy) * 0.6))
    ao *= 0.5 + 0.5 * smooth(0.0, 0.34, edge)
    M["panel"] = material("CabinetPanel", albedo=save("panel", col * ao[..., None]),
                          normal=normal_map("panel_n", height, 0.9), ormap=orm("panel_r", rough + 0.2))

    # Brick wall above the dado rail, with the soft shadow of the cabinet baked in.
    w, h = 2048, 832
    xx, yy = plane_grid(-9, 9, DADO_Y, 6.0, w, h)
    bw, bh, gap = 0.56, 0.2, 0.022
    row = np.floor(yy / bh)
    shifted = xx + (row % 2) * bw * 0.5
    cell = np.floor(shifted / bw)
    fx = shifted - cell * bw
    fy = yy - row * bh
    wobble = noise(h, w, 9, 9, 60) * 0.0045
    edge = np.minimum(np.minimum(fx, bw - fx), np.minimum(fy, bh - fy)) + wobble
    face = smooth(gap * 0.45, gap * 1.05, edge)
    tone = (np.sin(cell * 12.9898 + row * 78.233) * 43758.5453) % 1.0
    brick = mix(rgb("#4a1f15"), rgb("#7c3a24"), tone.astype(np.float32))
    brick = mix(brick, rgb("#2e1712"), smooth(0.82, 1.0, (tone * 7.31) % 1.0))
    grit = noise(h, w, 3, 3, 61)
    blotch = noise(h, w, 45, 30, 62)
    brick = brick * (1 + 0.09 * grit + 0.13 * blotch)[..., None]
    mortar = rgb("#5a4a3d") * (1 + 0.1 * grit)[..., None]
    col = mix(mortar, brick, face)
    d = rect_dist(xx, yy + 0.18, -DOOR_X1, DOOR_X1, CAB_B, CAB_T)
    col *= (0.42 + 0.58 * smooth(0.0, 0.55, d))[..., None]
    col *= (1 - 0.45 * smooth(4.6, 9.0, np.abs(xx)))[..., None]
    col *= (1 - 0.4 * smooth(3.3, 5.6, yy))[..., None]
    height = face * 2.4 + grit * 0.22 * face + blotch * 0.25
    M["brick"] = material("Brick", albedo=save("brick", col), normal=normal_map("brick_n", height, 1.6),
                          ormap=orm("brick_r", 0.86 + 0.04 * grit))

    # Plank floor, grain running towards the player.
    w, h = 2048, 1024
    xx, zz = plane_grid(-9, 9, WALL_Z, 8.75, w, h)
    depth = (8.75 + WALL_Z) - zz           # rows run from the wall (top) to the player
    pw = 0.62
    plank = np.floor((xx + 9) / pw)
    col, height, rough = wood(w, h, 70, "#24100a", "#4a2410", "#6e3a1a", bands=22)
    col, height, rough = np.transpose(col, (1, 0, 2)), height.T, rough.T
    shift = ((np.sin(plank * 91.7) * 4375.85) % 1.0).astype(np.float32)
    col = col * (0.82 + 0.36 * shift)[..., None]
    fx = (xx + 9) - plank * pw
    seam = smooth(0.003, 0.014, np.minimum(fx, pw - fx))
    butt = np.abs(((depth + shift * 3.1) % 3.1) - 1.55)
    seam *= smooth(0.003, 0.012, butt)
    col *= (0.35 + 0.65 * seam)[..., None]
    col *= (0.45 + 0.55 * smooth(0.0, 0.7, depth))[..., None]
    M["floor"] = material("Floor", albedo=save("floor", col), normal=normal_map("floor_n", height + seam * 2.2, 1.0),
                          ormap=orm("floor_r", rough + 0.08 + 0.3 * (1 - seam)))

    # Ribbed rubber-backed dart mat.
    w, h = 512, 1024
    grit = noise(h, w, 2.2, 2.2, 80)
    col = rgb("#11271c") * (1 + 0.16 * grit + 0.08 * noise(h, w, 40, 40, 81))[..., None]
    xx, yy = plane_grid(-1, 1, 0, 1, w, h)
    for line in (0.84,):
        col = mix(col, rgb("#c9b27c"), (np.abs(np.abs(xx) - line) < 0.022).astype(np.float32) * 0.85)
    col = mix(col, rgb("#a8322a"), ((np.abs(yy - 0.5) < 0.012) & (np.abs(xx) < 0.84)).astype(np.float32) * 0.85)
    M["mat"] = material("DartMat", albedo=save("mat", col), normal=normal_map("mat_n", grit, 0.9), rough=0.92)

    # Aged, hand-polished brass.
    blot = noise(512, 512, 50, 50, 90)
    brush = noise(512, 512, 40, 1.0, 91)
    col = mix(rgb("#c99b4e"), rgb("#e8c377"), 0.5 + 0.3 * blot)
    col = mix(col, rgb("#8d6a31"), smooth(0.7, 2.2, noise(512, 512, 14, 14, 92)) * 0.6)
    brass_n = normal_map("brass_n", brush * 0.25 + noise(512, 512, 6, 6, 93) * 0.2, 0.35)
    M["brass"] = material("Brass", albedo=save("brass", col), normal=brass_n,
                          ormap=orm("brass_r", 0.25 + 0.07 * blot + 0.03 * brush, 1.0))
    M["brass_dark"] = material("BrassDark", color=lin("#8a6a34"), metal=1.0, rough=0.38)

    brush = noise(512, 512, 60, 0.9, 95)
    M["steel"] = material("BullSteel", color=lin("#d5d8dc"), normal=normal_map("steel_n", brush, 0.3), metal=1.0, rough=0.24)
    M["wire"] = material("Wire", color=lin("#dfe3e8"), metal=1.0, rough=0.36)
    M["numbers"] = material("Numbers", color=lin("#f4f2ea"), metal=0.35, rough=0.28, emit=lin("#f4f2ea"), emit_power=0.4)
    M["side"] = material("BoardSide", color=lin("#141110"), rough=0.62)
    M["felt"] = material("EraserFelt", color=lin("#8c806c"), rough=1.0)
    M["chalk_w"] = material("ChalkStick", color=lin("#f2eee4"), rough=0.95)
    M["chalk_y"] = material("ChalkStickBlue", color=lin("#f0cf6a"), rough=0.95)
    M["glow"] = material("LampGlow", color=(1, 0.82, 0.55), emit=(1.0, 0.62, 0.26), emit_power=9.0)
    M["glass"] = material("BulbGlass", color=(1, 0.8, 0.5), emit=(1.0, 0.66, 0.3), emit_power=2.2, rough=0.15)
    M["shade_in"] = material("ShadeInner", color=lin("#f3d9a4"), rough=0.5, emit=lin("#ffb35c"), emit_power=0.75)
    M["linen"] = material("SconceShade", color=lin("#d8b47a"), rough=0.9, emit=lin("#ff9d45"), emit_power=0.42)
    return M


def sisal_textures():
    """Spotless championship sisal: exact scoring geometry, fine bristle grain, no marks of any kind."""
    n = 2048
    xs = (np.arange(n, dtype=np.float32) + 0.5) / n * 2 - 1
    x, y = np.meshgrid(xs * FACE_R / S, -xs * FACE_R / S)     # in scoring-radius units
    r = np.hypot(x, y)
    aa = FACE_R / S * 2 / n
    ang = (np.degrees(np.arctan2(x, y)) + 9.0) % 360.0         # clockwise from the top
    seg = (ang // 18).astype(np.int32) % 20
    frac = (ang % 18.0) / 18.0
    # Anti-alias the radial boundaries by blending towards the neighbour segment.
    dist = np.minimum(frac, 1 - frac) * np.radians(18) * r
    other = np.where(frac < 0.5, (seg - 1) % 20, (seg + 1) % 20)
    w_other = np.clip(0.5 - dist / aa, 0, 0.5)

    def single(s):
        return np.where((s % 2 == 0)[..., None], rgb("#161413"), rgb("#e6d3a3"))

    def ringc(s):
        return np.where((s % 2 == 0)[..., None], rgb("#b8231d"), rgb("#147a3c"))

    def blend(fn):
        a, b = fn(seg).astype(np.float32), fn(other).astype(np.float32)
        return a + (b - a) * w_other[..., None]

    def disc(rad):
        return np.clip((rad - r) / aa + 0.5, 0, 1)

    col = np.ones((n, n, 3), np.float32) * rgb("#0f0e0d")

    def paint(rad, c):
        nonlocal col
        col = mix(col, c, disc(rad))

    ring_c = blend(ringc)
    paint(R_OUT1, ring_c)
    paint(R_OUT0, blend(single))
    paint(R_IN1, ring_c)
    paint(R_IN0, blend(single))
    paint(R_OUTER_BULL, rgb("#147a3c"))
    paint(R_BULL, rgb("#c0241e"))

    # End-grain bristles: tiny, low contrast and symmetric so nothing reads as a pin hole.
    fine = np.tanh(noise(n, n, 2.6, 2.6, 101))
    clump = np.tanh(noise(n, n, 9, 9, 102))
    lum = col.mean(-1)
    gain = 1 + 0.06 * fine + 0.025 * clump
    col = col * gain[..., None] + (0.008 * fine * (lum < 0.2))[..., None]
    normal = normal_map("sisal_n", fine * 0.55 + clump * 0.35, 0.9)
    rough = orm("sisal_r", (0.9 + 0.04 * fine)[::2, ::2])
    return save("sisal", col), normal, rough


def chalk_scoreboard():
    w, h = 512, 922
    base = rgb("#1d4632") * (1 + 0.05 * noise(h, w, 3, 3, 110) + 0.09 * noise(h, w, 60, 30, 111))[..., None]
    smudge = smooth(0.4, 2.4, noise(h, w, 80, 18, 112))
    base = mix(base, rgb("#8fae9c"), smudge * 0.12)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    chalk = font_path("CaveatBrush-Regular.ttf")
    big, mid, num = ImageFont.truetype(chalk, 96), ImageFont.truetype(chalk, 66), ImageFont.truetype(chalk, 60)
    white, yellow = (244, 240, 228, 235), (255, 222, 130, 240)
    d.text((256, 82), "501", font=big, fill=yellow, anchor="mm")
    d.line((56, 140, 456, 136), fill=white, width=5)
    d.text((148, 190), "HOME", font=mid, fill=white, anchor="mm")
    d.text((372, 190), "AWAY", font=mid, fill=white, anchor="mm")
    d.line((258, 156, 254, 700), fill=white, width=5)
    d.line((52, 232, 460, 236), fill=white, width=4)
    for i, (a, b) in enumerate((("501", "501"), ("441", "456"), ("381", "356"), ("281", "311"), ("181", "226"), ("121", ""))):
        yy = 282 + i * 76
        for x, t in ((148, a), (372, b)):
            d.text((x, yy), t, font=num, fill=white, anchor="mm")
            if i < 5 and t and not (i == 4 and x > 256):
                d.line((x - 48, yy + 8, x + 50, yy - 8), fill=(244, 240, 228, 150), width=4)
    # tally marks
    for g in range(3):
        x0 = 82 + g * 132
        for k in range(4):
            d.line((x0 + k * 18, 752, x0 + k * 18 - 5, 820), fill=white, width=5)
        d.line((x0 - 16, 806, x0 + 66, 764), fill=white, width=5)
    d.text((256, 866), "game on!", font=mid, fill=yellow, anchor="mm")
    a = np.asarray(layer, np.float32) / 255
    alpha = a[..., 3] * np.clip(0.86 + 0.16 * noise(h, w, 1.4, 1.4, 113), 0, 1)
    return save("scoreboard", mix(base, a[..., :3], alpha))


# ---------------------------------------------------------------------------------------------
# Scene
# ---------------------------------------------------------------------------------------------

def build_board(M):
    albedo, normal, rough = sisal_textures()
    face = material("BoardFace", albedo=albedo, normal=normal, ormap=rough)
    bm = bmesh.new()
    seg = 160
    c = bm.verts.new(B((0, 0, 0.001)))
    ring = [bm.verts.new(B((FACE_R * math.cos(TAU * i / seg), FACE_R * math.sin(TAU * i / seg), 0.001))) for i in range(seg)]
    for i in range(seg):
        bm.faces.new((c, ring[i], ring[(i + 1) % seg]))
    o = obj("face", bm, face, smooth_faces=False)
    set_uv(o, lambda p, n: (p[0] / (2 * FACE_R) + 0.5, p[1] / (2 * FACE_R) + 0.5))

    lathe("board_side", (0, 0, 0), [(FACE_R + 0.004, -0.145), (FACE_R + 0.012, -0.12), (FACE_R + 0.012, -0.004), (FACE_R - 0.01, 0.0005)], M["side"], segments=160)
    torus("surround", (0, 0, 0.0), FACE_R + 0.004, 0.02, M["steel"], segments=200, sides=12)
    torus("surround_brass", (0, 0, -0.075), FACE_R + 0.016, 0.011, M["brass"], segments=200)
    torus("number_wire_out", (0, 0, 0.008), 1.118 * S, 0.006, M["brass_dark"], segments=220, sides=10)
    torus("number_wire_in", (0, 0, 0.008), 1.012 * S, 0.0055, M["brass_dark"], segments=220, sides=10)

    wz = 0.0045
    for rad in (R_IN0, R_IN1, R_OUT0, R_OUT1):
        torus("spider_ring", (0, 0, wz), rad * S, 0.0042, M["wire"], segments=220, sides=8)
    torus("outer_bull_ring", (0, 0, 0.006), R_OUTER_BULL * S, 0.0072, M["brass"], segments=96, sides=10)
    torus("inner_bull_ring", (0, 0, 0.0065), R_BULL * S, 0.0058, M["brass"], segments=72, sides=10)
    for i in range(20):
        a = math.radians(9 + 18 * i)
        dx, dy = math.sin(a), math.cos(a)
        tube("spider", [(dx * r * S, dy * r * S, wz + 0.0008) for r in (R_OUTER_BULL, R_OUT1 + 0.008)], 0.0042, M["wire"], sides=8)
        # Staples where each radial wire crosses a ring.
        for rad in (R_IN0, R_IN1, R_OUT0, R_OUT1):
            px, py = -dy * 0.009, dx * 0.009
            cx, cy = dx * rad * S, dy * rad * S
            tube("staple", [(cx - px, cy - py, wz + 0.0035), (cx + px, cy + py, wz + 0.0035)], 0.0026, M["steel"], sides=6)

    font = bpy.data.fonts.load(font_path("Oswald-VariableFont_wght.ttf", "DejaVuSansCondensed-Bold.ttf"))
    for i, value in enumerate(ORDER):
        a = math.radians(18 * i)
        curve = bpy.data.curves.new("num", "FONT")
        curve.body = str(value)
        curve.font = font
        curve.size = 0.19
        curve.align_x = "CENTER"
        curve.align_y = "CENTER"
        curve.offset = 0.0032
        curve.extrude = 0.004
        curve.bevel_depth = 0.0014
        curve.resolution_u = 5
        o = bpy.data.objects.new("num", curve)
        bpy.context.scene.collection.objects.link(o)
        o.location = B((math.sin(a) * 1.065 * S, math.cos(a) * 1.065 * S, 0.01))
        o.rotation_euler = (math.radians(90), 0, 0)
        curve.materials.append(M["numbers"])


def build_cabinet(M):
    profile = [(0.0, WALL_Z), (0.0, -0.062), (0.014, -0.043), (0.052, -0.04), (0.075, -0.058), (0.098, -0.056),
               (0.112, -0.064), (0.13, -0.082), (0.158, -0.09), (0.176, -0.098), (0.192, -0.11), (0.192, -0.146)]
    moulding("cab_frame", -CAB_X, CAB_X, CAB_B, CAB_T, profile, M["mahogany"])
    quad("cab_back", -2.46, 2.46, -2.74, 2.57, -0.145, M["panel"])
    bead = [(0.19, -0.146), (0.19, -0.128), (0.197, -0.12), (0.207, -0.122), (0.214, -0.132), (0.214, -0.146)]
    moulding("cab_bead", -CAB_X, CAB_X, CAB_B, CAB_T, bead, M["brass"], uv=1.2)

    # Cornice and plinth give the cabinet a furniture silhouette.
    box("cornice", (-2.78, CAB_T, -0.25), (2.78, CAB_T + 0.07, -0.03), M["mahogany"], bevel=0.022)
    box("cornice_cap", (-2.72, CAB_T + 0.06, -0.25), (2.72, CAB_T + 0.11, -0.055), M["mahogany"], bevel=0.016, offset=(0.3, 0.4))
    box("plinth", (-2.72, CAB_B - 0.08, -0.25), (2.72, CAB_B, -0.045), M["mahogany"], bevel=0.022, offset=(0.1, 0.7))

    def brass_corners(x0, x1, y0, y1, z, arm=0.24, wid=0.062):
        for cx, sx in ((x0, 1), (x1, -1)):
            for cy, sy in ((y0, 1), (y1, -1)):
                for w, h in ((arm, wid), (wid, arm)):
                    box("corner", (min(cx, cx + sx * w), min(cy, cy + sy * h), z),
                        (max(cx, cx + sx * w), max(cy, cy + sy * h), z + 0.014 + (0.001 if w < h else 0)), M["brass"], bevel=0.005, uv=1.3)
                for ox, oy in ((0.04, 0.031), (0.17, 0.031), (0.031, 0.17)):
                    sphere("rivet", (cx + sx * ox, cy + sy * oy, z + 0.015), 0.013, M["brass_dark"], segments=12, scale=(1, 1, 0.55))

    brass_corners(-CAB_X + 0.008, CAB_X - 0.008, CAB_B + 0.008, CAB_T - 0.008, -0.043)

    door_profile = [(0.0, WALL_Z), (0.0, -0.095), (0.016, -0.075), (0.085, -0.072), (0.105, -0.09),
                    (0.135, -0.096), (0.16, -0.112), (0.175, -0.126), (0.175, -0.146)]
    for side in (-1, 1):
        x0, x1 = sorted((side * DOOR_X0, side * DOOR_X1))
        moulding("door_frame", x0, x1, CAB_B, CAB_T, door_profile, M["mahogany"])
        sx0, sx1 = sorted((side * SLATE_X0, side * SLATE_X1))
        box("door_back", (x0 + 0.17, CAB_B + 0.17, WALL_Z), (x1 - 0.17, CAB_T - 0.17, -0.145), M["mahogany"], bevel=0, uv=0.4, grain="y")
        # Slate surround, lower raised panel and chalk ledge.
        moulding("slate_frame", sx0 - 0.07, sx1 + 0.07, SLATE_B - 0.07, SLATE_T + 0.07,
                 [(0.0, -0.146), (0.008, -0.106), (0.035, -0.096), (0.055, -0.11), (0.07, -0.135)], M["walnut"])
        moulding("panel_mould", sx0 - 0.04, sx1 + 0.04, -2.62, -1.14,
                 [(0.0, -0.146), (0.012, -0.108), (0.042, -0.102), (0.07, -0.124), (0.09, -0.146)], M["mahogany"])
        box("raised_field", (sx0 + 0.1, -2.46, -0.15), (sx1 - 0.1, -1.3, -0.11), M["mahogany"], bevel=0.035, segments=1, uv=0.45, grain="y", offset=(0.2 * side, 0.3))
        ty = SLATE_B - 0.11
        box("tray", (sx0 - 0.1, ty - 0.055, -0.145), (sx1 + 0.1, ty, 0.035), M["walnut"], bevel=0.014)
        box("tray_lip", (sx0 - 0.1, ty - 0.01, 0.01), (sx1 + 0.1, ty + 0.028, 0.035), M["walnut"], bevel=0.008)
        brass_corners(x0 + 0.008, x1 - 0.008, CAB_B + 0.008, CAB_T - 0.008, -0.078, arm=0.2, wid=0.05)
        # Butt hinges between carcass and door.
        for hy in (1.95, 0.0, -2.05):
            hx = side * 2.67
            lathe("knuckle", (hx, hy, -0.038), [(0.0, -0.2), (0.022, -0.19), (0.032, -0.17), (0.032, 0.17), (0.022, 0.19), (0.0, 0.2)], M["brass"], segments=20, axis=(0, 1, 0))
            for k in (-1, 1):
                box("leaf", (min(hx, hx + k * 0.15), hy - 0.15, -0.075), (max(hx, hx + k * 0.15), hy + 0.15, -0.045), M["brass"], bevel=0.006, uv=1.4)
                for sy in (-0.09, 0.09):
                    sphere("screw", (hx + k * 0.095, hy + sy, -0.045), 0.018, M["brass_dark"], segments=12, scale=(1, 1, 0.4))
        lathe("knob", (side * 4.82, -0.1, -0.075), [(0.045, 0.0), (0.03, 0.02), (0.022, 0.05), (0.048, 0.075), (0.052, 0.095), (0.035, 0.115), (0.0, 0.122)], M["brass"], segments=32)

    # Left slate: the game paints "Strive for the highest score" onto this surface.
    slate = material("Chalkboard", color=lin("#1f4a35"), rough=0.85)
    quad("slate_left", -SLATE_X1, -SLATE_X0, SLATE_B, SLATE_T, -0.135, slate)
    board = material("Scoreboard", albedo=chalk_scoreboard(), rough=0.85)
    quad("slate_right", SLATE_X0, SLATE_X1, SLATE_B, SLATE_T, -0.135, board)

    ty = SLATE_B - 0.11
    def stick(name, x, length, mat, z=-0.05):
        lathe(name, (x, ty + 0.022, z), [(0.0, 0), (0.02, 0.004), (0.022, 0.012), (0.019, length - 0.006), (0.0, length)], mat, segments=16, axis=(1, 0, 0.08))

    stick("chalk_a", -4.45, 0.24, M["chalk_w"])
    stick("chalk_b", -4.08, 0.17, M["chalk_y"])
    stick("chalk_c", 3.15, 0.2, M["chalk_w"])
    stick("chalk_d", 3.45, 0.12, M["chalk_y"], -0.02)
    for x0 in (-3.55, 4.05):
        box("eraser_felt", (x0, ty, -0.105), (x0 + 0.34, ty + 0.03, -0.015), M["felt"], bevel=0.008)
        box("eraser_wood", (x0 - 0.005, ty + 0.03, -0.11), (x0 + 0.345, ty + 0.085, -0.01), M["mahogany"], bevel=0.018, offset=(0.4, 0.1))


def build_room(M):
    quad("wall", -9, 9, DADO_Y, 6.0, WALL_Z, M["brick"])
    quad("wall_low", -9, 9, FLOOR_Y, DADO_Y, WALL_Z, M["walnut"])
    set_uv(bpy.context.scene.collection.objects[-1], lambda p, n: (p[1] * 0.45, p[0] * 0.45))
    # Raised-panel wainscot.
    pitch = 1.5
    for i in range(-6, 6):
        x0 = i * pitch + 0.12
        x1 = x0 + pitch - 0.24
        moulding("wain_mould", x0, x1, -2.9, -1.62,
                 [(0.0, WALL_Z), (0.015, -0.214), (0.045, -0.21), (0.075, -0.232), (0.095, WALL_Z)], M["walnut"])
        box("wain_field", (x0 + 0.15, -2.75, -0.256), (x1 - 0.15, -1.77, -0.222), M["walnut"], bevel=0.03, segments=1, uv=0.5, grain="y", offset=(i * 0.17, 0))
    box("dado", (-9, DADO_Y - 0.05, -0.26), (9, DADO_Y + 0.05, -0.19), M["walnut"], bevel=0.024, uv=0.45)
    box("dado_under", (-9, DADO_Y - 0.12, -0.26), (9, DADO_Y - 0.05, -0.218), M["walnut"], bevel=0.016, uv=0.45, offset=(0.2, 0.5))
    box("skirting", (-9, FLOOR_Y, -0.26), (9, FLOOR_Y + 0.19, -0.2), M["walnut"], bevel=0.02, uv=0.45)

    bm = bmesh.new()
    vs = [bm.verts.new(B(p)) for p in ((-9, FLOOR_Y, WALL_Z), (-9, FLOOR_Y, 8.75), (9, FLOOR_Y, 8.75), (9, FLOOR_Y, WALL_Z))]
    bm.faces.new(vs)
    o = obj("floor", bm, M["floor"], smooth_faces=False)
    set_uv(o, lambda p, n: ((p[0] + 9) / 18, 1 - (p[2] - WALL_Z) / 9.0))

    o = box("dart_mat", (-1.45, FLOOR_Y, 0.55), (1.45, FLOOR_Y + 0.008, 6.4), M["mat"], bevel=0.003, segments=1)
    set_uv(o, lambda p, n: ((p[0] + 1.45) / 2.9, (p[2] - 0.55) / 5.85))


def build_arm():
    """The throwing arm: fuse the original capsule fingers into one continuous hand, smooth it and
    give skin, knit sleeve and ribbed cuff their own textures. Pose and size are unchanged."""
    bpy.ops.import_scene.gltf(filepath=os.path.join(HERE, "bullseye-src", "bullseye-arm.glb"))
    source = [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for o in source:
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(source) > 1:
        bpy.ops.object.join()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.separate(type="MATERIAL")
    bpy.ops.object.mode_set(mode="OBJECT")
    for o in list(bpy.context.scene.collection.all_objects):
        if o.type != "MESH":
            bpy.data.objects.remove(o)

    n = 1024
    mottle = noise(n, n, 40, 40, 130)
    speck = noise(n, n, 7, 7, 131)
    skin = mix(rgb("#c8906f"), rgb("#d9a585"), 0.5 + 0.35 * mottle)
    skin = mix(skin, rgb("#b86f58"), smooth(0.6, 2.4, noise(n, n, 75, 75, 132)) * 0.45) * (1 + 0.018 * speck)[..., None]
    pores = np.tanh(noise(n, n, 3, 3, 133))
    crease = np.tanh(noise(n, n, 22, 4, 134))
    k = np.arange(n, dtype=np.float32)
    knit_h = (np.abs(np.sin(k * math.pi / 16))[None, :] * (0.7 + 0.3 * np.sin(k * math.pi / 6))[:, None]).astype(np.float32)
    knit = rgb("#26344f") * (0.82 + 0.3 * knit_h + 0.05 * speck)[..., None]
    mats = {
        "Skin": material("Skin", albedo=save("skin", skin), normal=normal_map("skin_n", pores * 0.5 + crease * 0.45, 0.8), rough=0.56),
        "Sleeve": material("Sleeve", albedo=save("knit", knit), normal=normal_map("knit_n", knit_h, 2.4), rough=0.9),
        "Cuff": material("Cuff", albedo=save("cuff", knit * 0.72), normal=normal_map("cuff_n", knit_h, 3.6), rough=0.86),
    }
    for o in [o for o in bpy.context.scene.collection.all_objects if o.type == "MESH"]:
        kind = o.data.materials[o.data.polygons[0].material_index].name.split(".")[0]
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True)
        if kind == "Skin":
            r = o.modifiers.new("fuse", "REMESH")
            r.mode = "VOXEL"
            r.voxel_size = 0.011
            bpy.ops.object.modifier_apply(modifier=r.name)
            sm = o.modifiers.new("relax", "SMOOTH")
            sm.factor = 0.6
            sm.iterations = 9
            bpy.ops.object.modifier_apply(modifier=sm.name)
            tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
            d = o.modifiers.new("thin", "DECIMATE")
            d.ratio = min(1.0, 16000 / tris)
            bpy.ops.object.modifier_apply(modifier=d.name)
        o.data.materials.clear()
        o.data.materials.append(mats.get(kind, mats["Skin"]))
        for p in o.data.polygons:
            p.material_index = 0
            p.use_smooth = True
        while o.data.uv_layers:
            o.data.uv_layers.remove(o.data.uv_layers[0])
        for a in list(o.data.color_attributes):
            o.data.color_attributes.remove(a)
        box_map(o, 0.9 if kind == "Skin" else 2.2)


def build_lamps(M):
    # Spun-brass gooseneck lamp over the cabinet, its shade tipped towards the board.
    plate = (0, 3.55, -0.22)
    lathe("lamp_plate", (0, 3.55, WALL_Z), [(0.24, 0.0), (0.235, 0.025), (0.19, 0.045), (0.11, 0.055), (0.07, 0.09), (0.0, 0.1)], M["brass"], segments=56)
    centre = Vector((0, 3.2, 0.7))
    axis = Vector((0, -0.93, -0.37)).normalized()       # opening direction
    top = centre - axis * 0.25
    pts = []
    p0, p1, p2, p3 = Vector(plate), Vector((0, 3.98, 0.12)), top - axis * 0.36, top - axis * 0.05
    for k in range(33):
        t = k / 32
        pts.append(p0 * (1 - t) ** 3 + p1 * 3 * t * (1 - t) ** 2 + p2 * 3 * t * t * (1 - t) + p3 * t ** 3)
    tube("lamp_neck", pts, 0.035, M["brass"], sides=18)
    for k in (8, 17):
        sphere("lamp_joint", pts[k], 0.052, M["brass_dark"], segments=20)
    outer = [(0.0, -0.1), (0.07, -0.095), (0.085, -0.03), (0.125, -0.012), (0.135, 0.02), (0.24, 0.055),
             (0.38, 0.14), (0.49, 0.25), (0.55, 0.35), (0.575, 0.385), (0.6, 0.392), (0.605, 0.41), (0.585, 0.422)]
    base = centre - axis * 0.25
    lathe("shade_out", base, outer, M["brass"], segments=80, axis=axis, uv_u=4, uv_v=1.5)
    inner = [(0.585, 0.422), (0.555, 0.405), (0.52, 0.34), (0.45, 0.245), (0.34, 0.15), (0.2, 0.08), (0.0, 0.055)]
    lathe("shade_in", base, inner, M["shade_in"], segments=80, axis=axis)
    lathe("socket", base, [(0.0, 0.05), (0.075, 0.06), (0.075, 0.14), (0.055, 0.155), (0.0, 0.16)], M["brass_dark"], segments=32, axis=axis)
    bulb = base + axis * 0.27
    lathe("bulb", base, [(0.045, 0.155), (0.06, 0.185), (0.105, 0.235), (0.118, 0.29), (0.1, 0.34), (0.055, 0.375), (0.0, 0.386)], M["glass"], segments=40, axis=axis)
    torus("filament", bulb + axis * 0.11, 0.055, 0.012, M["glow"], segments=48, sides=8, axis=axis)

    for side in (-1, 1):
        x = side * 5.95
        lathe("sconce_plate", (x, 0.95, WALL_Z), [(0.17, 0.0), (0.165, 0.02), (0.12, 0.035), (0.05, 0.045), (0.0, 0.05)], M["brass"], segments=40)
        p0, p1, p2, p3 = Vector((x, 0.95, -0.22)), Vector((x, 0.6, 0.02)), Vector((x, 0.72, 0.24)), Vector((x, 1.14, 0.2))
        pts = [p0 * (1 - t) ** 3 + p1 * 3 * t * (1 - t) ** 2 + p2 * 3 * t * t * (1 - t) + p3 * t ** 3 for t in (k / 20 for k in range(21))]
        tube("sconce_arm", pts, 0.026, M["brass"])
        lathe("sconce_cup", (x, 1.14, 0.2), [(0.0, -0.02), (0.085, 0.01), (0.095, 0.05), (0.035, 0.07), (0.035, 0.16)], M["brass"], segments=32, axis=(0, 1, 0))
        lathe("sconce_shade", (x, 1.24, 0.2), [(0.3, 0.0), (0.17, 0.42)], M["linen"], segments=48, axis=(0, 1, 0))
        for r, y in ((0.302, 1.24), (0.172, 1.66)):
            torus("sconce_trim", (x, y, 0.2), r, 0.012, M["brass"], segments=64, axis=(0, 1, 0))


# ---------------------------------------------------------------------------------------------
# Dart (tip at the origin, flights towards +Z)
# ---------------------------------------------------------------------------------------------

def dart_lathe(name, profile, mat, segments=48, uv_u=1.0, uv_v=1.0):
    """profile is [(radius, distance behind the tip)]."""
    return lathe(name, (0, 0, 0), [(r, -d) for r, d in profile], mat, segments=segments, axis=(0, 0, -1), uv_u=uv_u, uv_v=uv_v)


def build_dart():
    # Diamond knurl normal map, repeated around and along the barrel.
    n = 256
    u = (np.arange(n) + 0.5) / n
    uu, vv = np.meshgrid(u, u)
    tri = lambda t: np.abs((t % 1.0) - 0.5) * 2
    knurl = np.minimum(tri((uu + vv) * 4), tri((uu - vv) * 4)).astype(np.float32)
    knurl_n = normal_map("knurl_n", knurl, 9.0)
    grain = noise(n, n, 40, 0.9, 120)
    brushed = normal_map("brushed_n", grain, 0.35)

    steel = material("Steel", color=lin("#dde0e5"), metal=1.0, rough=0.12, normal=brushed)
    tungsten = material("Barrel", color=lin("#8d9098"), metal=1.0, rough=0.27, normal=knurl_n)
    smooth_w = material("Groove", color=lin("#b4b7be"), metal=1.0, rough=0.2, normal=brushed)
    gold = material("GoldRing", color=lin("#e6bd6a"), metal=1.0, rough=0.2)
    red = material("RingRed", color=lin("#c01f22"), metal=0.85, rough=0.22)
    blue = material("RingBlue", color=lin("#1f56c8"), metal=0.85, rough=0.22)
    shaft = material("Shaft", color=lin("#1d4f9e"), metal=0.85, rough=0.27, normal=brushed)

    dart_lathe("tip", [(0.0, 0.0), (0.0022, 0.008), (0.0058, 0.045), (0.0075, 0.11), (0.0082, 0.19), (0.0115, 0.2), (0.012, 0.222)], steel, segments=32)
    dart_lathe("nose", [(0.012, 0.212), (0.0215, 0.218), (0.0285, 0.232), (0.031, 0.246)], smooth_w, segments=56)
    d = 0.246
    prof = [(0.031, d)]
    zones = []
    # alternating knurled grips and machined grooves
    for kind, length in (("g", 0.05), ("s", 0.022), ("k", 0.082), ("s", 0.022), ("k", 0.082), ("g", 0.012)):
        zones.append((kind, d, d + length))
        d += length
    for kind, a, b in zones:
        if kind == "k":
            dart_lathe("knurl", [(0.0318, a), (0.0322, a + 0.004), (0.0322, b - 0.004), (0.0318, b)], tungsten, segments=56, uv_u=3, uv_v=1 / 0.066)
        elif kind == "s":
            cuts = [(0.0318, a)]
            for k in range(3):
                c = a + (b - a) * (k + 0.5) / 3
                cuts += [(0.0318, c - 0.0028), (0.027, c - 0.0012), (0.027, c + 0.0012), (0.0318, c + 0.0028)]
            cuts.append((0.0318, b))
            dart_lathe("grooves", cuts, smooth_w, segments=56)
        else:
            dart_lathe("plain", [(0.031, a), (0.032, a + 0.003), (0.032, b - 0.003), (0.031, b)], smooth_w, segments=56)
    dart_lathe("ring_red", [(0.0322, 0.256), (0.0334, 0.259), (0.0334, 0.27), (0.0322, 0.273)], red, segments=56)
    dart_lathe("ring_blue", [(0.0322, 0.5), (0.0334, 0.503), (0.0334, 0.512), (0.0322, 0.515)], blue, segments=56)
    dart_lathe("rear", [(0.031, d), (0.0305, d + 0.006), (0.024, d + 0.02), (0.0165, d + 0.028)], gold, segments=48)
    dart_lathe("shaft", [(0.0165, 0.543), (0.0145, 0.56), (0.0135, 0.62), (0.0158, 0.624), (0.0158, 0.632), (0.013, 0.636),
                         (0.0122, 0.72), (0.0138, 0.724), (0.0138, 0.732), (0.0112, 0.736), (0.0105, 0.782)], shaft, segments=32)

    # Woven nylon flights with a printed stripe and star.
    def flight_textures(name, base, accent):
        w, h = 512, 256                      # u: front to back, v: axis to edge
        img = Image.new("RGB", (w, h), base)
        dr = ImageDraw.Draw(img)
        dr.polygon([(150, 0), (235, 0), (125, 256), (40, 256)], fill=accent)
        dr.polygon([(255, 0), (280, 0), (170, 256), (145, 256)], fill=accent)
        star = []
        for k in range(10):
            a = -math.pi / 2 + k * math.pi / 5
            rr = 46 if k % 2 == 0 else 19
            star.append((362 + math.cos(a) * rr, 112 + math.sin(a) * rr))
        dr.polygon(star, fill=(250, 244, 226))
        yy, xx = np.mgrid[0:h, 0:w]
        weave = (np.sin(xx * TAU / 6) * np.sin(yy * TAU / 6)).astype(np.float32)
        col = np.asarray(img, np.float32) / 255 * (1 + 0.07 * weave)[..., None]
        return save(name, col), normal_map(name + "_n", weave, 0.9)

    ra, rn = flight_textures("flight_red", (178, 20, 24), (236, 184, 70))
    ga, gn = flight_textures("flight_gold", (226, 172, 56), (150, 20, 24))
    flight_red = material("FlightRed", albedo=ra, normal=rn, rough=0.34, coat=0.4)
    flight_gold = material("FlightGold", albedo=ga, normal=gn, rough=0.34, coat=0.4)

    outline = [(0.0, 0.006), (-0.04, 0.032), (-0.09, 0.062), (-0.13, 0.074), (-0.2, 0.076), (-0.232, 0.068),
               (-0.244, 0.048), (-0.232, 0.028), (-0.2, 0.012), (-0.1, 0.006)]
    thick = 0.0014
    for pair, mat, base in ((0, flight_red, math.radians(45)), (1, flight_gold, math.radians(135))):
        bm = bmesh.new()
        uvl = bm.loops.layers.uv.new("UVMap")
        for side in (0, 1):
            ang = base + side * math.pi
            ca, sa = math.cos(ang), math.sin(ang)
            nx, ny = -sa * thick, ca * thick
            va, vb = [], []
            for along, rad in outline:
                z = 0.74 - along
                va.append(bm.verts.new(B((rad * ca + nx, rad * sa + ny, z))))
                vb.append(bm.verts.new(B((rad * ca - nx, rad * sa - ny, z))))
            uvs = [(-a / 0.244, r / 0.077) for a, r in outline]
            fa = bm.faces.new(va)
            for loop, uv in zip(fa.loops, uvs):
                loop[uvl].uv = uv
            fb = bm.faces.new(list(reversed(vb)))
            for loop, uv in zip(fb.loops, list(reversed(uvs))):
                loop[uvl].uv = uv
            count = len(outline)
            for i in range(count):
                j = (i + 1) % count
                f = bm.faces.new((va[i], vb[i], vb[j], va[j]))
                for loop, uv in zip(f.loops, (uvs[i], uvs[i], uvs[j], uvs[j])):
                    loop[uvl].uv = uv
        obj("flight", bm, mat, smooth_faces=False)
    dart_lathe("stem", [(0.0105, 0.74), (0.009, 0.984), (0.0, 0.992)], shaft, segments=20)


# ---------------------------------------------------------------------------------------------

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def export(name, root):
    # Curves (the numerals) become meshes, then everything joins into one object so the game draws
    # one primitive per material.
    bpy.ops.object.select_all(action="DESELECT")
    for o in list(bpy.context.scene.collection.objects):
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
    bpy.ops.object.convert(target="MESH")
    meshes = [o for o in bpy.context.scene.collection.objects]
    for o in meshes:
        uvs = o.data.uv_layers
        if not uvs:
            uvs.new(name="UVMap")
        else:
            uvs[0].name = "UVMap"
    bpy.ops.object.join()
    bpy.context.active_object.name = root
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, name), export_format="GLB", export_yup=True,
                              export_apply=True, export_image_format="JPEG", export_jpeg_quality=88,
                              export_tangents=False, export_cameras=False, export_lights=False)
    print("wrote", name, os.path.getsize(os.path.join(OUT, name)))


if __name__ == "__main__":
    reset()
    materials = scene_materials()
    build_board(materials)
    build_cabinet(materials)
    build_room(materials)
    build_lamps(materials)
    export("bullseye-scene.glb", "BullseyeScene")
    reset()
    build_dart()
    export("bullseye-dart.glb", "Dart")
    reset()
    build_arm()
    export("bullseye-arm.glb", "ThrowingArm")
