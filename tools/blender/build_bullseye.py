"""Bullseye art upgrade: championship dartboard, mahogany cabinet with brass fittings,
overhead brass pub lamp, framed chalkboard with chalk tray, and sculpted pro darts.

Run from the repo root:
  blender -b -P tools/blender/build_bullseye.py

The script starts from the original Bullseye models (kept in tools/blender/bullseye-src/) and
adds detail, so every gameplay anchor stays put: the board face plane, the scoring rings in the
board texture, the cabinet extents used for missed darts, the chalkboard, and the dart's tip
(origin), grip and four separable fins. Material names are kept because the game places parts
by material name (see enlargeBoard in client/src/BullseyeWorld.tsx).

Coordinates below are Blender's: X right, Z up, and -Y towards the player.
"""
import math
import os
import random
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "bullseye-src")
OUT = os.path.abspath(os.path.join(HERE, "..", "..", "client", "assets", "models"))
TAU = math.tau

# Board texture mapping: the face disc of radius 1.135 spans UV radius 0.227 around (0.5, 0.5).
FACE_R = 1.135
UV_PER_UNIT = 0.227 / FACE_R


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(11)


def material(name, color, rough=0.45, metal=0.0, emit=None, power=1.0, coat=0.0):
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
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = power
    return m


def box_uv(obj, scale=1.0):
    """Simple box projection so added wooden parts pick up the wood texture."""
    me = obj.data
    uv = me.uv_layers.active or me.uv_layers.new(name="UVMap")
    for p in me.polygons:
        n = p.normal
        ax = max(range(3), key=lambda k: abs(n[k]))
        for li in p.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            if ax == 0:
                u, v = co.y, co.z
            elif ax == 1:
                u, v = co.x, co.z
            else:
                u, v = co.x, co.y
            uv.data[li].uv = (u * scale + 0.5, v * scale + 0.5)


def add_box(name, lo, hi, mat, bevel=0.012, segments=3, uv=True):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.active_object
    o.name = name
    o.scale = (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
    o.location = tuple((lo[k] + hi[k]) / 2 for k in range(3))
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0:
        b = o.modifiers.new("bevel", "BEVEL")
        b.width = bevel
        b.segments = segments
        b.limit_method = "ANGLE"
        bpy.ops.object.modifier_apply(modifier=b.name)
    o.data.materials.append(mat)
    if uv:
        box_uv(o)
    for p in o.data.polygons:
        p.use_smooth = False
    return o


def add_cyl(name, radius, depth, loc, mat, axis="Y", verts=48, bevel=0.0, r2=None):
    if r2 is None:
        bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc)
    else:
        bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=radius, radius2=r2, depth=depth, location=loc)
    o = bpy.context.active_object
    o.name = name
    if axis == "Y":
        o.rotation_euler = (math.radians(90), 0, 0)
    elif axis == "X":
        o.rotation_euler = (0, math.radians(90), 0)
    bpy.ops.object.transform_apply(rotation=True)
    if bevel > 0:
        b = o.modifiers.new("bevel", "BEVEL")
        b.width = bevel
        b.segments = 2
        b.limit_method = "ANGLE"
        b.angle_limit = math.radians(40)
        bpy.ops.object.modifier_apply(modifier=b.name)
    o.data.materials.append(mat)
    for p in o.data.polygons:
        p.use_smooth = len(p.vertices) == 4
    return o


def add_sphere(name, radius, loc, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=radius, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(mat)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def tube_along(name, pts, radius, mat, verts=12):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 3
    curve.use_fill_caps = True
    sp = curve.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    for p, co in zip(sp.points, pts):
        p.co = (co.x, co.y, co.z, 1)
    o = bpy.data.objects.new(name, curve)
    bpy.context.scene.collection.objects.link(o)
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.convert(target="MESH")
    o = bpy.context.active_object
    o.data.materials.append(mat)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def add_torus(name, major, minor, loc, mat, segments=96, sides=12):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, location=loc,
                                     major_segments=segments, minor_segments=sides,
                                     rotation=(math.radians(90), 0, 0))
    o = bpy.context.active_object
    o.name = name
    bpy.ops.object.transform_apply(rotation=True)
    o.data.materials.append(mat)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def add_ring_band(name, r_in, r_out, y_front, y_back, mat, segments=128):
    """Flat annular band facing the player (front at smaller y)."""
    bm = bmesh.new()
    rings = []
    for y in (y_front, y_back):
        for r in (r_in, r_out):
            rings.append([bm.verts.new((r * math.cos(TAU * i / segments), y, r * math.sin(TAU * i / segments))) for i in range(segments)])
    fi, fo, bi, bo = rings
    for i in range(segments):
        j = (i + 1) % segments
        bm.faces.new((fi[i], fo[i], fo[j], fi[j]))
        bm.faces.new((bi[j], bo[j], bo[i], bi[i]))
        bm.faces.new((fo[i], bo[i], bo[j], fo[j]))
        bm.faces.new((fi[j], bi[j], bi[i], fi[i]))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(mat)
    return o


def join_all(name):
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        # apply location so vertex coordinates are in scene space
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    o.data.name = name
    # merge material slots with the same name
    remap = {}
    keep = []
    for i, m in enumerate(o.data.materials):
        base = m.name.split(".")[0] if m else None
        target = bpy.data.materials.get(base) if base else None
        if target is None:
            target = m
        if target not in keep:
            keep.append(target)
        remap[i] = keep.index(target)
    idx = [remap[p.material_index] for p in o.data.polygons]
    o.data.materials.clear()
    for m in keep:
        o.data.materials.append(m)
    for p, i in zip(o.data.polygons, idx):
        p.material_index = i
    return o


def export(path, jpeg=False):
    kwargs = dict(filepath=path, export_format="GLB", export_yup=True, export_apply=True)
    if jpeg:
        kwargs.update(export_image_format="JPEG", export_jpeg_quality=88)
    bpy.ops.export_scene.gltf(**kwargs)
    print("wrote", path, os.path.getsize(path))


# ---------------------------------------------------------------------------------------------
# Sisal board texture
# ---------------------------------------------------------------------------------------------

def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.clip(c, 0, None), 1 / 2.4) - 0.055)


def value_noise(h, w, cells, rng):
    g = rng.random((cells + 1, cells + 1)).astype(np.float32)
    ys = np.linspace(0, cells, h, endpoint=False)
    xs = np.linspace(0, cells, w, endpoint=False)
    y0 = np.floor(ys).astype(int)
    x0 = np.floor(xs).astype(int)
    fy = (ys - y0)[:, None]
    fx = (xs - x0)[None, :]
    fy = fy * fy * (3 - 2 * fy)
    fx = fx * fx * (3 - 2 * fx)
    a = g[y0][:, x0]
    b = g[y0][:, x0 + 1]
    c = g[y0 + 1][:, x0]
    d = g[y0 + 1][:, x0 + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def sisal_texture(img):
    W, H = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)
    # Blender stores image rows bottom-up; work top-down like the texture appears.
    rgb = px[::-1, :, :3].copy()  # linear
    srgb = linear_to_srgb(rgb)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    dx = xx + 0.5 - W / 2
    dy = yy + 0.5 - H / 2
    r = np.sqrt(dx * dx + dy * dy) / (UV_PER_UNIT * W)  # board units
    theta = np.arctan2(-dy, dx)
    rng = np.random.default_rng(5)

    lum = srgb.mean(axis=2)
    mx = srgb.max(axis=2)
    mn = srgb.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1e-4)
    is_red = (srgb[..., 0] > 0.35) & (srgb[..., 0] > srgb[..., 1] * 1.8) & (r < 1.01)
    is_green = (srgb[..., 1] > srgb[..., 0] * 1.4) & (srgb[..., 1] > 0.25) & (r < 1.01)
    is_black = (lum < 0.16) & (r < 1.08)
    is_cream = (lum > 0.45) & (sat < 0.45) & (r < 1.0)
    surround = r >= 1.0767

    # Sisal: tightly packed fibre bundles running radially (from the compressed agave strands),
    # plus fine grain and slow mottling.
    streak_phase = theta * 520 + 2.2 * np.sin(r * 9.0) + 1.3 * np.sin(theta * 37 + r * 3)
    streak = np.sin(streak_phase) * 0.5 + 0.5
    streak2 = np.sin(theta * 1231 + 3.0 * np.sin(r * 17.0 + theta * 5)) * 0.5 + 0.5
    grain = rng.random((H, W)).astype(np.float32)
    mottle = value_noise(H, W, 18, rng) * 0.6 + value_noise(H, W, 60, rng) * 0.4
    fibre = (streak - 0.5) * 0.16 + (streak2 - 0.5) * 0.08 + (grain - 0.5) * 0.10 + (mottle - 0.5) * 0.16

    # Old dart holes: tiny dark pin pricks, denser around the treble 20 (top) and trebles / bull.
    holes = np.zeros((H, W), dtype=np.float32)
    ppu = UV_PER_UNIT * W  # pixels per board unit

    def stamp(cx_u, cy_u, rad_px, depth):
        cx = W / 2 + cx_u * ppu
        cy = H / 2 - cy_u * ppu
        x0, x1 = int(max(0, cx - rad_px * 3)), int(min(W, cx + rad_px * 3 + 1))
        y0, y1 = int(max(0, cy - rad_px * 3)), int(min(H, cy + rad_px * 3 + 1))
        if x1 <= x0 or y1 <= y0:
            return
        gx = np.arange(x0, x1)[None, :] + 0.5 - cx
        gy = np.arange(y0, y1)[:, None] + 0.5 - cy
        d2 = gx * gx + gy * gy
        holes[y0:y1, x0:x1] += depth * np.exp(-d2 / (2 * rad_px * rad_px))

    def sector_point(sector_centre_deg, radius, spread_deg, spread_r):
        a = math.radians(sector_centre_deg + rng.normal(0, spread_deg))
        rr = radius + rng.normal(0, spread_r)
        return rr * math.cos(a), rr * math.sin(a)

    # 20 is at the top (90 deg); sectors run clockwise every 18 deg.
    for _ in range(150):
        stamp(*sector_point(90, 0.61, 5.5, 0.02), rng.uniform(1.2, 2.2), rng.uniform(0.35, 0.7))
    for _ in range(70):
        stamp(*sector_point(90, 0.80, 6.0, 0.12), rng.uniform(1.1, 2.0), rng.uniform(0.3, 0.6))
    for centre in (90 - 18, 90 + 18, 90 - 3 * 18, 90 + 3 * 18):
        for _ in range(40):
            stamp(*sector_point(centre, 0.61, 5.5, 0.02), rng.uniform(1.1, 2.0), rng.uniform(0.3, 0.6))
    for _ in range(60):
        a = rng.uniform(0, TAU)
        rr = abs(rng.normal(0, 0.035))
        stamp(rr * math.cos(a), rr * math.sin(a), rng.uniform(1.0, 1.8), rng.uniform(0.3, 0.6))
    for _ in range(260):
        a = rng.uniform(0, TAU)
        rr = rng.uniform(0.11, 0.99)
        stamp(rr * math.cos(a), rr * math.sin(a), rng.uniform(0.9, 1.6), rng.uniform(0.2, 0.45))
    holes = np.clip(holes, 0, 0.85)

    out = srgb.copy()
    board = ~surround
    # fibre shading on the playing surface
    shade = 1.0 + fibre
    for mask, strength in ((is_cream, 1.0), (is_black, 1.35), (is_red, 0.8), (is_green, 0.8)):
        m = mask & board
        f = 1.0 + (shade - 1.0) * strength
        out[m] = out[m] * f[m][:, None]
    # richer, slightly deeper championship colours
    m = is_red
    out[m] = out[m] * np.array([1.02, 0.86, 0.84], dtype=np.float32)
    m = is_green
    out[m] = out[m] * np.array([0.86, 1.0, 0.9], dtype=np.float32)
    m = is_cream
    out[m] = out[m] * np.array([1.0, 0.985, 0.94], dtype=np.float32)
    # holes darken the sisal
    hb = board & (r < 1.0)
    out[hb] = out[hb] * (1.0 - holes[hb])[:, None]

    # Surround: deep black band, then the dark outer ring with a fine turned texture.
    ring = surround & (r < 1.135 + 0.002)
    out[ring] = out[ring] * (1.0 + (grain[ring] - 0.5) * 0.12 + (np.sin(r[ring] * 900) * 0.04))[:, None]

    # Cabinet back panel around the board: richer mahogany with long grain and varnish depth.
    wood = surround & ~ring
    wg = np.sin((dy / H) * 260 + 3.5 * value_noise(H, W, 6, rng) * 6 + 1.2 * np.sin(dx / W * 9)) * 0.5 + 0.5
    wf = 1.0 + (wg - 0.5) * 0.10 + (grain - 0.5) * 0.05 + (value_noise(H, W, 4, rng) - 0.5) * 0.18
    tint = np.array([1.06, 0.9, 0.82], dtype=np.float32)
    out[wood] = out[wood] * wf[wood][:, None] * tint

    out = np.clip(out, 0, 1)
    lin = srgb_to_linear(out)
    px[::-1, :, :3] = lin
    img.pixels[:] = px.reshape(-1).tolist()
    img.update()


# ---------------------------------------------------------------------------------------------
# Scene
# ---------------------------------------------------------------------------------------------

def build_scene():
    reset()
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, "bullseye-scene.glb"))
    scene_obj = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
    bpy.context.view_layer.objects.active = scene_obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Repaint the board face with sisal fibres.
    face_mat = bpy.data.materials["BoardFace"]
    for n in face_mat.node_tree.nodes:
        if n.type == "TEX_IMAGE" and n.image:
            sisal_texture(n.image)
            n.image.pack()

    brass = material("Brass", (0.86, 0.62, 0.26), rough=0.24, metal=1.0)
    brass_dark = material("BrassDark", (0.55, 0.37, 0.14), rough=0.36, metal=1.0)
    mahogany = material("Mahogany", (0.20, 0.075, 0.035), rough=0.32, metal=0.0, coat=0.6)
    wood = bpy.data.materials["Wood"]
    dark = bpy.data.materials["DarkWood"]
    steel = material("BullSteel", (0.78, 0.79, 0.82), rough=0.2, metal=1.0)
    lamp_glow = material("LampGlow", (1.0, 0.86, 0.62), rough=0.3, emit=(1.0, 0.78, 0.48), power=5.0)
    chalk_white = material("ChalkStick", (0.92, 0.9, 0.84), rough=0.9)
    chalk_blue = material("ChalkStickBlue", (0.36, 0.55, 0.78), rough=0.9)

    parts = []

    # --- Cabinet: raised beveled mahogany moulding just inside the outer edge of the frame.
    # Frame front face is at y = 0.06; moulding stands proud of it.
    fo_x, fo_top, fo_bot = 1.65, 1.73, -1.83
    mw = 0.075
    inset = 0.018
    y0, y1 = 0.012, 0.062
    L, Rr = -fo_x + inset, fo_x - inset
    T, B = fo_top - inset, fo_bot + inset
    parts.append(add_box("mould_top", (L, y0, T - mw), (Rr, y1, T), mahogany, bevel=0.014, segments=3))
    parts.append(add_box("mould_bot", (L, y0, B), (Rr, y1, B + mw), mahogany, bevel=0.014, segments=3))
    parts.append(add_box("mould_left", (L, y0, B + mw), (L + mw, y1, T - mw), mahogany, bevel=0.014, segments=3))
    parts.append(add_box("mould_right", (Rr - mw, y0, B + mw), (Rr, y1, T - mw), mahogany, bevel=0.014, segments=3))
    # Thin brass bead along the inner lip of the moulding.
    bw = 0.014
    by0, by1 = 0.004, 0.03
    iL, iR = L + mw, Rr - mw
    iT, iB = T - mw, B + mw
    parts.append(add_box("bead_top", (iL - bw, by0, iT - bw), (iR + bw, by1, iT), brass, bevel=0.004, segments=2))
    parts.append(add_box("bead_bot", (iL - bw, by0, iB), (iR + bw, by1, iB + bw), brass, bevel=0.004, segments=2))
    parts.append(add_box("bead_left", (iL - bw, by0, iB), (iL, by1, iT), brass, bevel=0.004, segments=2))
    parts.append(add_box("bead_right", (iR, by0, iB), (iR + bw, by1, iT), brass, bevel=0.004, segments=2))
    # Brass outer edge trim on the frame's front lip.
    ew = 0.012
    parts.append(add_box("edge_top", (-fo_x, 0.045, fo_top - ew), (fo_x, 0.061, fo_top), brass_dark, bevel=0.003, segments=2))
    parts.append(add_box("edge_bot", (-fo_x, 0.045, fo_bot), (fo_x, 0.061, fo_bot + ew), brass_dark, bevel=0.003, segments=2))

    # --- Brass hinges on the left stile and a brass latch on the right (cabinet door hardware).
    for zc in (1.22, -1.32):
        x0, x1 = -1.632, -1.40
        parts.append(add_box("hinge_leaf", (x0, 0.034, zc - 0.075), (x1, 0.06, zc + 0.075), brass, bevel=0.006, segments=2))
        parts.append(add_cyl("hinge_knuckle", 0.024, 0.17, (x0 + 0.012, 0.034, zc), brass, axis="Z", verts=20, bevel=0.004))
        for sz in (-0.045, 0.045):
            for sx in (x0 + 0.07, x1 - 0.035):
                parts.append(add_cyl("hinge_screw", 0.011, 0.006, (sx, 0.031, zc + sz), brass_dark, axis="Y", verts=12))
    parts.append(add_box("latch_plate", (1.43, 0.036, -0.09), (1.632, 0.06, 0.09), brass, bevel=0.006, segments=2))
    parts.append(add_cyl("latch_knob", 0.03, 0.03, (1.535, 0.022, 0.0), brass, axis="Y", verts=24, bevel=0.006))

    # --- Brass corner caps on the cabinet frame.
    for sx in (-1, 1):
        for zc, sz in ((fo_top, -1), (fo_bot, 1)):
            cx = sx * fo_x
            parts.append(add_box("corner_h", (min(cx, cx - sx * 0.2), 0.04, min(zc, zc + sz * 0.05)),
                                 (max(cx, cx - sx * 0.2), 0.062, max(zc, zc + sz * 0.05)), brass, bevel=0.005, segments=2))
            parts.append(add_box("corner_v", (min(cx, cx - sx * 0.05), 0.04, min(zc, zc + sz * 0.2)),
                                 (max(cx, cx - sx * 0.05), 0.062, max(zc, zc + sz * 0.2)), brass, bevel=0.005, segments=2))

    # --- Board: polished steel surround ring and gleaming bull rings.
    parts.append(add_torus("surround_ring", 1.128, 0.011, (0, -0.004, 0), steel, segments=160, sides=10))
    parts.append(add_torus("outer_bull_ring", 0.0735, 0.0042, (0, -0.0045, 0), brass, segments=64, sides=8))
    parts.append(add_torus("inner_bull_ring", 0.0455, 0.0032, (0, -0.005, 0), brass, segments=48, sides=8))

    # --- Overhead pub lamp: polished brass picture light on a back plate, with two swept arms
    # carrying a half-round shade that opens down toward the board.
    plate_z = 2.24
    parts.append(add_box("lamp_plate", (-0.17, 0.205, plate_z - 0.12), (0.17, 0.25, plate_z + 0.12), brass, bevel=0.014, segments=3))
    parts.append(add_box("lamp_plate_in", (-0.13, 0.196, plate_z - 0.085), (0.13, 0.206, plate_z + 0.085), brass_dark, bevel=0.006, segments=2))
    for sz in (-0.07, 0.07):
        parts.append(add_sphere("lamp_screw", 0.013, (0.0, 0.19, plate_z + sz), brass))
    shade_y, shade_z = -0.30, 2.02
    for sx in (-0.40, 0.40):
        pts = []
        for k in range(13):
            t = k / 12
            # sweep forward and down from the plate, easing into the shade
            y = 0.2 + (shade_y - 0.2) * (t * t * (3 - 2 * t))
            z = plate_z - 0.02 + (shade_z + 0.1 - (plate_z - 0.02)) * t + 0.05 * math.sin(t * math.pi)
            pts.append(Vector((sx, y, z)))
        parts.append(tube_along("lamp_arm", pts, 0.017, brass))
        parts.append(add_sphere("lamp_knuckle", 0.03, (sx, 0.2, plate_z - 0.02), brass_dark))
    # shade shell: upper half of a cylinder along X, brass outside
    seg = 32
    half = 1.45 / 2
    bm = bmesh.new()
    outer, inner = [], []
    for rr, store in ((0.125, outer), (0.115, inner)):
        for ex in (-half, half):
            row = []
            for i in range(seg + 1):
                a = math.pi * i / seg  # 0..pi : upper half, y = -r*cos? use z = r*sin
                row.append(bm.verts.new((ex, shade_y - rr * math.cos(a), shade_z + rr * math.sin(a))))
            store.append(row)
    for i in range(seg):
        bm.faces.new((outer[0][i], outer[1][i], outer[1][i + 1], outer[0][i + 1]))
        bm.faces.new((inner[0][i + 1], inner[1][i + 1], inner[1][i], inner[0][i]))
    for e in (0, seg):
        bm.faces.new((outer[0][e], inner[0][e], inner[1][e], outer[1][e]))
    for k, ex in ((0, -half), (1, half)):
        for i in range(seg):
            bm.faces.new((outer[k][i], inner[k][i], inner[k][i + 1], outer[k][i + 1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new("lamp_shade")
    bm.to_mesh(me)
    bm.free()
    shade = bpy.data.objects.new("lamp_shade", me)
    bpy.context.scene.collection.objects.link(shade)
    me.materials.append(brass)
    for p in me.polygons:
        p.use_smooth = True
    parts.append(shade)
    for sx in (-half, half):
        parts.append(add_cyl("shade_cap", 0.132, 0.018, (sx, shade_y, shade_z), brass_dark, axis="X", verts=40, bevel=0.004))
        parts.append(add_sphere("shade_finial", 0.03, (sx * 1.06, shade_y, shade_z), brass))
    # warm strip light tucked up inside the shade
    parts.append(add_cyl("lamp_tube", 0.028, 1.34, (0, shade_y, shade_z + 0.035), lamp_glow, axis="X", verts=20))

    # --- Chalkboard: beveled wood frame, brass corners and a chalk tray with chalk and eraser.
    cx0, cx1 = -3.85, -2.15
    cz0, cz1 = -0.7, 1.4
    fw = 0.07
    fy0, fy1 = 0.1, 0.162
    parts.append(add_box("chalk_frame_top", (cx0 - fw, fy0, cz1), (cx1 + fw, fy1, cz1 + fw), wood, bevel=0.014, segments=3))
    parts.append(add_box("chalk_frame_left", (cx0 - fw, fy0, cz0), (cx0, fy1, cz1), wood, bevel=0.014, segments=3))
    parts.append(add_box("chalk_frame_right", (cx1, fy0, cz0), (cx1 + fw, fy1, cz1), wood, bevel=0.014, segments=3))
    parts.append(add_box("chalk_frame_bot", (cx0 - fw, fy0, cz0 - fw), (cx1 + fw, fy1, cz0), wood, bevel=0.014, segments=3))
    for sx in (cx0 - fw, cx1 + fw - 0.09):
        for zc in (cz0 - fw, cz1 + fw - 0.09):
            parts.append(add_box("chalk_corner", (sx, fy0 - 0.006, zc), (sx + 0.09, fy0 + 0.004, zc + 0.09), brass, bevel=0.006, segments=2))
    # chalk tray projecting toward the player, with a rounded front lip
    tz = cz0 - fw
    parts.append(add_box("chalk_tray", (cx0 - fw, -0.1, tz - 0.05), (cx1 + fw, 0.16, tz), dark, bevel=0.012, segments=3))
    parts.append(add_box("chalk_tray_lip", (cx0 - fw, -0.115, tz - 0.05), (cx1 + fw, -0.085, tz + 0.025), wood, bevel=0.01, segments=3))
    parts.append(add_cyl("chalk_white", 0.018, 0.2, (-3.45, -0.04, tz + 0.018), chalk_white, axis="X", verts=14))
    parts.append(add_cyl("chalk_blue", 0.018, 0.16, (-3.12, -0.035, tz + 0.018), chalk_blue, axis="X", verts=14))
    parts.append(add_box("eraser", (-2.8, -0.08, tz), (-2.5, 0.0, tz + 0.06), dark, bevel=0.008, segments=2))
    parts.append(add_box("eraser_felt", (-2.8, -0.08, tz), (-2.5, 0.0, tz + 0.018), material("EraserFelt", (0.55, 0.5, 0.42), rough=1.0), bevel=0.004, segments=2))

    # --- Wall depth: a bevelled dado rail cap and skirting highlight are already modelled; add a
    # warm brass picture rail line high on the wall for depth.
    parts.append(add_box("picture_rail", (-9.0, 0.215, 3.05), (9.0, 0.25, 3.11), dark, bevel=0.012, segments=2))

    join_all("BullseyeScene")
    export(os.path.join(OUT, "bullseye-scene.glb"), jpeg=True)


# ---------------------------------------------------------------------------------------------
# Dart
# ---------------------------------------------------------------------------------------------

def lathe(name, profile, mat, segments=48, angle_offset=0.0):
    """Revolve a (radius, y) profile around the Y axis (the dart's axis)."""
    bm = bmesh.new()
    rings = []
    for r, y in profile:
        if r <= 1e-6:
            rings.append([bm.verts.new((0, y, 0))])
        else:
            rings.append([bm.verts.new((r * math.cos(TAU * i / segments + angle_offset), y, r * math.sin(TAU * i / segments + angle_offset))) for i in range(segments)])
    for a, b in zip(rings, rings[1:]):
        for i in range(segments):
            j = (i + 1) % segments
            if len(a) == 1 and len(b) == 1:
                continue
            if len(a) == 1:
                bm.faces.new((a[0], b[i], b[j]))
            elif len(b) == 1:
                bm.faces.new((a[i], b[0], a[j]))
            else:
                bm.faces.new((a[i], b[i], b[j], a[j]))
    # caps
    if len(rings[0]) > 1:
        bm.faces.new(list(reversed(rings[0])))
    if len(rings[-1]) > 1:
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = len(p.vertices) == 4
    return o


def build_dart():
    reset()
    steel = material("Steel", (0.82, 0.83, 0.85), rough=0.14, metal=1.0)
    tungsten = material("Barrel", (0.62, 0.63, 0.66), rough=0.3, metal=1.0)
    groove = material("Groove", (0.16, 0.16, 0.18), rough=0.42, metal=1.0)
    gold = material("GoldRing", (0.88, 0.66, 0.28), rough=0.22, metal=1.0)
    red = material("RingRed", (0.75, 0.06, 0.06), rough=0.25, metal=0.85)
    blue = material("RingBlue", (0.08, 0.28, 0.8), rough=0.25, metal=0.85)
    shaft = material("Shaft", (0.08, 0.32, 0.62), rough=0.28, metal=0.8)
    flight_red = material("FlightRed", (0.8, 0.08, 0.07), rough=0.42)
    flight_gold = material("FlightGold", (0.92, 0.7, 0.24), rough=0.42)

    # Tip at y = 0, flights toward -Y (which becomes +Z in the game).
    lathe("tip", [(0.0, 0.0), (0.0035, -0.012), (0.0065, -0.05), (0.0085, -0.14), (0.0095, -0.2), (0.0125, -0.205), (0.0125, -0.222)], steel, segments=32)
    lathe("nose_collar", [(0.0125, -0.214), (0.024, -0.222), (0.027, -0.23)], gold, segments=48)

    # Barrel with machined grip rings and knurl bands.
    prof = [(0.027, -0.228)]
    y = -0.228
    rings = []
    # grip ring positions along the barrel
    y = -0.236
    while y > -0.512:
        rings.append(y)
        y -= 0.0075
    prof = [(0.0265, -0.228), (0.0315, -0.234)]
    for yc in rings:
        depth = 0.0026 if (-0.47 < yc < -0.42 or -0.33 < yc < -0.27) else 0.0018
        prof += [(0.0315, yc + 0.0022), (0.0315 - depth, yc + 0.0008), (0.0315 - depth, yc - 0.0008), (0.0315, yc - 0.0022)]
    prof += [(0.0315, -0.516), (0.027, -0.522)]
    lathe("barrel", prof, tungsten, segments=56)
    # coloured anodised rings near the nose and the rear
    lathe("ring_red", [(0.0318, -0.246), (0.0332, -0.25), (0.0332, -0.262), (0.0318, -0.266)], red, segments=56)
    lathe("ring_blue", [(0.0318, -0.484), (0.0332, -0.488), (0.0332, -0.5), (0.0318, -0.504)], blue, segments=56)
    lathe("rear_collar", [(0.027, -0.52), (0.03, -0.524), (0.03, -0.545), (0.02, -0.55)], gold, segments=48)

    # Anodised aluminium shaft, slim with a slight taper and grip rings.
    lathe("shaft", [(0.016, -0.548), (0.0145, -0.56), (0.0135, -0.62), (0.0155, -0.624), (0.0155, -0.63), (0.013, -0.634),
                    (0.0122, -0.72), (0.0135, -0.724), (0.0135, -0.73), (0.0112, -0.734), (0.0105, -0.782)], shaft, segments=32)

    # Four crisp angled flights, as two pairs of opposite fins (FlightRed / FlightGold), each fin
    # a thin solid with a bevelled edge. Outline in (along, radial) coordinates.
    outline = [(0.0, 0.006), (-0.05, 0.03), (-0.12, 0.062), (-0.2, 0.066), (-0.236, 0.058), (-0.24, 0.03), (-0.2, 0.012), (-0.1, 0.006)]
    thick = 0.0022
    for pair, mat, base in ((0, flight_red, math.radians(45)), (1, flight_gold, math.radians(135))):
        bm = bmesh.new()
        for side in (0, 1):
            ang = base + side * math.pi
            ca, sa = math.cos(ang), math.sin(ang)
            # fin plane spanned by axis (0,-1,0)?? along = -Y direction; radial = (ca, 0, sa)
            verts_a, verts_b = [], []
            for along, rad in outline:
                y = -0.74 + along
                px, pz = rad * ca, rad * sa
                # thickness perpendicular to the fin plane
                nx, nz = -sa, ca
                verts_a.append(bm.verts.new((px + nx * thick, y, pz + nz * thick)))
                verts_b.append(bm.verts.new((px - nx * thick, y, pz - nz * thick)))
            bm.faces.new(verts_a)
            bm.faces.new(list(reversed(verts_b)))
            n = len(outline)
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((verts_a[i], verts_b[i], verts_b[j], verts_a[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        me = bpy.data.meshes.new("flight")
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new("flight", me)
        bpy.context.scene.collection.objects.link(o)
        me.materials.append(mat)
        b = o.modifiers.new("bevel", "BEVEL")
        b.width = 0.0009
        b.segments = 2
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=b.name)
    # flight stem that holds the fins
    lathe("stem", [(0.0105, -0.74), (0.009, -0.985)], shaft, segments=20)

    join_all("Dart")
    export(os.path.join(OUT, "bullseye-dart.glb"))


if __name__ == "__main__":
    os.makedirs(SRC, exist_ok=True)
    for f in ("bullseye-scene.glb", "bullseye-dart.glb"):
        dst = os.path.join(SRC, f)
        if not os.path.exists(dst):
            import shutil
            shutil.copy(os.path.join(OUT, f), dst)
    build_scene()
    build_dart()
