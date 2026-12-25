"""Baked PBR texture atlases for Galaxy Blitz.

Each hull is unwrapped once, Cycles bakes object space position, normal, material id, edge
curvature and ambient occlusion into the atlas, and numpy paints panel seams, rivets, hatches,
decals, wear, grime and heat staining on top. Height detail is turned into a tangent space normal map.
"""
import math
import os

import bpy
import numpy as np

# ---------------------------------------------------------------- noise


def _hash(ix, iy, iz, seed=0):
    h = (ix.astype(np.uint32) * np.uint32(374761393) + iy.astype(np.uint32) * np.uint32(668265263)
         + iz.astype(np.uint32) * np.uint32(2147483647) + np.uint32((seed * 1274126177) & 0xFFFFFFFF))
    h = (h ^ (h >> np.uint32(13))) * np.uint32(1103515245)
    h ^= h >> np.uint32(16)
    return (h & np.uint32(0xFFFFFF)).astype(np.float32) / np.float32(0xFFFFFF)


def vnoise(p, seed=0):
    """Value noise in 0..1 at (N, 3) points."""
    i = np.floor(p).astype(np.int64)
    f = (p - i).astype(np.float32)
    f = f * f * (3 - 2 * f)
    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                out = out + w * _hash(i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz, seed)
    return out


def fbm(p, octaves=4, seed=0, gain=0.55):
    total, amp, norm = 0, 1.0, 0.0
    for o in range(octaves):
        total = total + amp * vnoise(p * (2.03 ** o), seed + o * 17)
        norm += amp
        amp *= gain
    return total / norm


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    # A per texel weight only needs a channel axis when it blends colors.
    t = t[:, None] if np.ndim(t) == 1 and max(np.ndim(a), np.ndim(b)) == 2 else t
    return a * (1 - t) + b * t


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


# ---------------------------------------------------------------- baking


def unwrap(obj, margin=0.0015, angle=66):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin, area_weight=0.0)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(margin=margin, rotate=True)
    bpy.ops.object.mode_set(mode="OBJECT")


def _bake_image(name, size):
    img = bpy.data.images.new(name, size, size, alpha=True, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    return img


def _read(img):
    a = np.empty(img.size[0] * img.size[1] * 4, np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(img.size[1], img.size[0], 4)


def _cache_path(owner, name, size):
    root = os.environ.get("GALAXY_BAKE_CACHE")
    return os.path.join(root, "%s-%s-%d.npy" % (owner, name, size)) if root else None


def cached(owner, name, size):
    """Bakes can be kept between runs (GALAXY_BAKE_CACHE=dir) while iterating on the paint."""
    path = _cache_path(owner, name, size)
    return np.load(path) if path and os.path.exists(path) else None


def keep(owner, name, size, data):
    path = _cache_path(owner, name, size)
    if path:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        np.save(path + ".tmp.npy", data)
        os.replace(path + ".tmp.npy", path)


def bake_maps(obj, size, ids, bevel_radius=0.012, ao_distance=0.3, ao_samples=48):
    """Bake position, normal, material id, edge mask and AO. `ids` maps material slot -> id."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.render.bake.margin = 8
    scene.render.bake.margin_type = "EXTEND"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("bake")
    scene.world.light_settings.distance = ao_distance

    originals = [slot.material for slot in obj.material_slots]
    bake_mats = []
    for index, slot in enumerate(obj.material_slots):
        m = bpy.data.materials.new("bake%d" % index)
        m.use_nodes = True
        slot.material = m
        bake_mats.append(m)

    out = {}

    def run(name, build, kind="EMIT", samples=1):
        kept = cached(obj.name, name, size)
        if kept is not None:
            out[name] = kept
            return
        img = _bake_image(name, size)
        for index, m in enumerate(bake_mats):
            nt = m.node_tree
            nt.nodes.clear()
            output = nt.nodes.new("ShaderNodeOutputMaterial")
            emit = nt.nodes.new("ShaderNodeEmission")
            nt.links.new(emit.outputs[0], output.inputs["Surface"])
            build(nt, emit, index)
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = img
            nt.nodes.active = tex
        scene.cycles.samples = samples
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type=kind)
        out[name] = _read(img)[:, :, :3].reshape(-1, 3).copy()
        bpy.data.images.remove(img)
        keep(obj.name, name, size, out[name])

    def position(nt, emit, index):
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        nt.links.new(geo.outputs["Position"], emit.inputs["Color"])

    def normal(nt, emit, index):
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        nt.links.new(geo.outputs["Normal"], emit.inputs["Color"])

    def ident(nt, emit, index):
        v = ids[index]
        emit.inputs["Color"].default_value = (v, v, v, 1)

    def edge(nt, emit, index):
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        bevel = nt.nodes.new("ShaderNodeBevel")
        bevel.inputs["Radius"].default_value = bevel_radius
        bevel.samples = 8
        dot = nt.nodes.new("ShaderNodeVectorMath")
        dot.operation = "DISTANCE"
        nt.links.new(bevel.outputs["Normal"], dot.inputs[0])
        nt.links.new(geo.outputs["Normal"], dot.inputs[1])
        nt.links.new(dot.outputs["Value"], emit.inputs["Color"])

    run("position", position)
    run("normal", normal)
    run("id", ident)
    run("edge", edge, samples=12)
    run("ao", lambda nt, emit, index: None, kind="AO", samples=ao_samples)

    for slot, m in zip(obj.material_slots, originals):
        slot.material = m
    for m in bake_mats:
        bpy.data.materials.remove(m)
    return out


# ---------------------------------------------------------------- surface painting


def panel_layout(p, n, cell, seed=3):
    """Brick-laid armor panels projected along the dominant normal axis, mirrored across X.

    Returns distance to the nearest seam, coordinates inside the panel, its size and two random values.
    """
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0])
    axis = np.argmax(np.abs(n) * np.array([1.0, 1.0, 1.15], np.float32), axis=1)
    u = np.where(axis == 0, q[:, 1], q[:, 0])
    v = np.where(axis == 2, q[:, 1], q[:, 2])
    cw, ch = cell
    ch_arr = np.where(axis == 2, ch, ch * 0.62)
    row = np.floor(v / ch_arr + 0.31).astype(np.int64)
    off = _hash(row, axis, row * 0, seed) * cw
    col = np.floor((u + off) / cw).astype(np.int64)
    cu = (u + off) - col * cw
    cv = v - (row - 0.31) * ch_arr
    w = np.full_like(u, cw)
    h = ch_arr.copy() if np.ndim(ch_arr) else np.full_like(u, ch_arr)
    split = _hash(col, row, axis, seed + 1)
    # Split some panels into two narrower or shorter plates.
    s1 = split < 0.3
    half = cu > cw * 0.5
    cu = np.where(s1 & half, cu - cw * 0.5, cu)
    w = np.where(s1, cw * 0.5, w)
    s2 = (split > 0.72)
    top = cv > h * 0.5
    cv = np.where(s2 & top, cv - h * 0.5, cv)
    h = np.where(s2, h * 0.5, h)
    sub = (s1 & half).astype(np.int64) + 2 * (s2 & top).astype(np.int64)
    du = np.minimum(cu, w - cu)
    dv = np.minimum(cv, h - cv)
    r1 = _hash(col * 4 + sub, row, axis, seed + 2)
    r2 = _hash(col * 4 + sub, row, axis, seed + 3)
    return {"dist": np.minimum(du, dv), "du": du, "dv": dv, "cu": cu, "cv": cv, "w": w, "h": h, "r1": r1, "r2": r2, "axis": axis}


def paint_hull(maps, size, palette, cell, unit, decals=None, heat=None, seed=5):
    """Compose base color, ORM and normal from baked maps.

    palette: {id: (linear color, roughness, metalness, painted, panels)}
    unit scales seam, rivet and scratch sizes in model units.
    """
    p = maps["position"].astype(np.float32)
    n = maps["normal"].astype(np.float32)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-6)
    ident = np.rint(maps["id"][:, 0] * 32).astype(np.int32)
    edge = np.clip(maps["edge"][:, 0] * 3.0, 0, 1)
    ao = np.clip(maps["ao"][:, 0], 0, 1)
    count = len(p)

    base = np.zeros((count, 3), np.float32)
    rough = np.full(count, 0.4, np.float32)
    metal = np.full(count, 0.8, np.float32)
    painted = np.zeros(count, np.float32)
    panels = np.zeros(count, np.float32)
    for key, (color, r, m, coat, has_panels) in palette.items():
        sel = ident == key
        base[sel] = color
        rough[sel] = r
        metal[sel] = m
        painted[sel] = coat
        panels[sel] = has_panels

    lay = panel_layout(p, n, cell, seed)
    fine = panel_layout(p, n, (cell[0] * 0.43, cell[1] * 0.37), seed + 40)

    # Per panel tone and finish differences, then two scales of mottling.
    tone = 1 + (lay["r1"] - 0.5) * 0.24 * panels
    accent_panel = (lay["r2"] > 0.89) & (panels > 0.5)
    tone = np.where(accent_panel, tone * 0.66, tone)
    mottled = fbm(p / (0.16 * unit), 4, seed + 7)
    speck = fbm(p / (0.022 * unit), 3, seed + 9)
    base = base * (tone * (0.82 + 0.36 * mottled) * (0.93 + 0.14 * speck))[:, None]
    rough = rough + (lay["r2"] - 0.5) * 0.16 * panels + (mottled - 0.5) * 0.2 + (speck - 0.5) * 0.08

    # Seams between armor plates.
    seam_w = 0.0065 * unit
    seam = (1 - smooth(seam_w * 0.45, seam_w, lay["dist"])) * panels
    groove = (1 - smooth(seam_w * 0.3, seam_w * 2.4, lay["dist"])) * panels
    detail_on = (fine["r1"] > 0.75) & (panels > 0.5)
    fine_seam = (1 - smooth(seam_w * 0.25, seam_w * 0.62, fine["dist"])) * detail_on

    # Rivet rows just inside each plate edge.
    inset, spacing, radius = 0.019 * unit, 0.047 * unit, 0.0062 * unit

    def rivet_row(across, along):
        a = np.mod(along, spacing) - spacing * 0.5
        return np.hypot(across - inset, a)

    rd = np.minimum(rivet_row(lay["dv"], lay["cu"]), rivet_row(lay["du"], lay["cv"]))
    rivet = (1 - smooth(radius * 0.55, radius, rd)) * panels * ((lay["r1"] > 0.35) | (lay["r2"] > 0.6)) * (lay["dist"] > seam_w)

    # Access hatches and vent slats on a few larger plates.
    big = (lay["w"] > cell[0] * 0.8) & (panels > 0.5)
    hx = lay["cu"] - lay["w"] * 0.5
    hy = lay["cv"] - lay["h"] * 0.5
    hatch_box = np.maximum(np.abs(hx) - lay["w"] * 0.22, np.abs(hy) - lay["h"] * 0.2)
    hatch = (1 - smooth(seam_w * 0.3, seam_w * 0.75, np.abs(hatch_box))) * big * (lay["r1"] > 0.68)
    vent_area = (hatch_box < -seam_w) & big & (lay["r2"] < 0.2)
    slat = np.mod(hy, 0.022 * unit) / (0.022 * unit)
    vent = vent_area * (1 - smooth(0.34, 0.5, np.abs(slat - 0.5)))

    height = (-0.0035 * unit) * seam - 0.0012 * unit * groove - 0.0018 * unit * fine_seam + 0.0028 * unit * rivet
    height += -0.0022 * unit * hatch - 0.0045 * unit * vent + (lay["r2"] - 0.5) * 0.0016 * unit * panels
    height += (speck - 0.5) * 0.00035 * unit

    base = base * (1 - 0.76 * seam)[:, None] * (1 - 0.45 * fine_seam)[:, None] * (1 - 0.7 * hatch)[:, None] * (1 - 0.82 * vent)[:, None]
    base = mix(base, np.clip(base * 1.7 + 0.02, 0, 1), rivet * 0.75)
    rough = rough + 0.35 * seam + 0.2 * vent - 0.12 * rivet

    if decals is not None:
        base, rough, metal = decals(p, n, base, rough, metal, lay)

    # Chipped paint and polished metal on exposed edges.
    chips = fbm(p / (0.03 * unit), 4, seed + 13)
    worn = smooth(0.18, 0.55, edge) * smooth(0.42, 0.66, chips) * (0.35 + 0.65 * painted)
    bare = np.array([0.56, 0.57, 0.6], np.float32)
    base = mix(base, bare, worn * 0.85)
    rough = mix(rough, 0.24, worn * 0.9)
    metal = mix(metal, 1.0, worn)
    height -= 0.0006 * unit * worn
    # A thin bright catch light on every bevel.
    base = base * (1 + 0.35 * smooth(0.1, 0.6, edge))[:, None]

    # Micro scratches: stretched noise in two directions.
    sc1 = vnoise(p * np.array([150, 9, 150], np.float32) / unit, seed + 21)
    sc2 = vnoise(np.stack([p[:, 0] + p[:, 1] * 0.7, p[:, 1] - p[:, 0] * 0.7, p[:, 2]], 1) * np.array([11, 170, 170], np.float32) / unit, seed + 22)
    mask = smooth(0.52, 0.72, fbm(p / (0.2 * unit), 3, seed + 23))
    scratch = np.maximum(smooth(0.83, 0.9, sc1), smooth(0.85, 0.92, sc2)) * mask
    base = mix(base, np.clip(base * 1.6 + 0.05, 0, 1), scratch * 0.55)
    rough = rough - 0.16 * scratch
    height -= 0.00045 * unit * scratch

    # Grime collects in seams and corners and streaks backwards from them.
    streak = fbm(p * np.array([38, 4.5, 38], np.float32) / unit, 3, seed + 31)
    grime = np.clip((1 - ao) * 1.2 + groove * 0.25 + smooth(0.56, 0.78, streak) * 0.45, 0, 1) * smooth(0.3, 0.7, fbm(p / (0.09 * unit), 3, seed + 33))
    base = mix(base, base * np.array([0.32, 0.28, 0.25], np.float32), grime * 0.8)
    rough = rough + 0.22 * grime

    if heat is not None:
        amount = heat(p)
        band = fbm(p / (0.035 * unit), 3, seed + 41)
        t = np.clip(amount + (band - 0.5) * 0.5, 0, 1)
        bronze = np.array([0.34, 0.16, 0.05], np.float32)
        violet = np.array([0.07, 0.04, 0.2], np.float32)
        soot = np.array([0.012, 0.01, 0.01], np.float32)
        tint = mix(mix(np.broadcast_to(bronze, (count, 3)), violet, smooth(0.35, 0.65, t)), soot, smooth(0.7, 1.0, t))
        base = mix(base, tint, smooth(0.05, 0.5, amount) * 0.8)

    # Bake a little occlusion into the color too, so crevices stay dark under strong key lights.
    base = base * (0.45 + 0.55 * ao)[:, None]
    orm = np.stack([ao, np.clip(rough, 0.08, 0.95), np.clip(metal, 0, 1)], 1)
    normal = normal_from_height(height, p, size)
    return srgb(base), orm, normal


def normal_from_height(height, p, size, strength=1.0):
    h = height.reshape(size, size)
    pos = p.reshape(size, size, 3)
    step = np.zeros((size, size), np.float32)
    out = np.zeros((size, size, 3), np.float32)
    for axis, channel in ((1, 0), (0, 1)):
        fwd, back = np.roll(h, -1, axis), np.roll(h, 1, axis)
        span = np.linalg.norm(np.roll(pos, -1, axis) - np.roll(pos, 1, axis), axis=2)
        step = np.median(span[::7, ::7])
        valid = (span < step * 3) & (span > 1e-5)
        slope = np.where(valid, (fwd - back) / np.maximum(span, step * 0.5), 0)
        out[:, :, channel] = -slope * strength
    out[:, :, 2] = 1
    out /= np.linalg.norm(out, axis=2, keepdims=True)
    return (out * 0.5 + 0.5).reshape(-1, 3)


# ---------------------------------------------------------------- images and materials


def image(name, rgb, size, color=False, shrink=1):
    if shrink > 1:
        rgb = rgb.reshape(size // shrink, shrink, size // shrink, shrink, 3).mean((1, 3)).reshape(-1, 3)
        size //= shrink
    img = bpy.data.images.new(name, size, size, alpha=False)
    img.colorspace_settings.name = "sRGB" if color else "Non-Color"
    rgba = np.ones((size * size, 4), np.float32)
    rgba[:, :3] = np.clip(rgb, 0, 1)
    img.pixels.foreach_set(rgba.ravel())
    img.file_format = "PNG"
    img.pack()
    return img


def textured_material(name, base, orm, normal, emissive=None, emissive_strength=1.0, coat=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]

    def tex(img):
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = img
        return node

    nt.links.new(tex(base).outputs["Color"], bsdf.inputs["Base Color"])
    orm_node = tex(orm)
    split = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(orm_node.outputs["Color"], split.inputs["Color"])
    nt.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    group = bpy.data.node_groups.get("glTF Material Output")
    if group is None:
        group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        group.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    gn = nt.nodes.new("ShaderNodeGroup")
    gn.node_tree = group
    nt.links.new(split.outputs["Red"], gn.inputs["Occlusion"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(tex(normal).outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    if emissive is not None:
        nt.links.new(tex(emissive).outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emissive_strength
    if coat:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.12
    return m
