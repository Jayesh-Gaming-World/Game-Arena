"""Packed PBR maps for the Turbo Rush models, generated with numpy so the build stays self contained.

Every textured material is box projected in metres at export time (see project_uvs), except the
ones in EXPLICIT, whose quads carry their own UVs.
"""
import bpy
import numpy as np
from mathutils import Vector

# material name -> metres covered by one texture tile
TILES = {}
EXPLICIT = {"LedSign", "Plate", "PlateRival"}


def noise2(size, cells, seed):
    """Seamless value noise in 0..1."""
    rng = np.random.default_rng(seed)
    grid = rng.random((cells, cells))
    t = np.arange(size) * cells / size
    i = t.astype(int)
    f = t - i
    f = f * f * (3 - 2 * f)
    j = (i + 1) % cells
    top = grid[i][:, i] * (1 - f) + grid[i][:, j] * f
    bot = grid[j][:, i] * (1 - f) + grid[j][:, j] * f
    return top * (1 - f[:, None]) + bot * f[:, None]


def fbm(size, cells, seed, octaves=4):
    total, amp, norm = 0.0, 1.0, 0.0
    for o in range(octaves):
        total = total + amp * noise2(size, cells * 2 ** o, seed + o)
        norm += amp
        amp *= 0.55
    return total / norm


def normal_from_height(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    n = np.stack([-dx, -dy, np.ones_like(h)], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def image(name, pixels, data=False):
    """pixels: (h, w) grey or (h, w, 3) in 0..1, row 0 at v = 0."""
    if pixels.ndim == 2:
        pixels = np.repeat(pixels[..., None], 3, axis=-1)
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=True)
    if data:
        img.colorspace_settings.name = "Non-Color"
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :3] = np.clip(pixels, 0, 1)
    img.pixels.foreach_set(rgba.ravel())
    img.file_format = "PNG"
    img.pack()
    return img


def apply(material, tile=None, albedo=None, normal=None, rough=None, emit=None, normal_strength=1.0):
    m = bpy.data.materials[material]
    nodes, links = m.node_tree.nodes, m.node_tree.links
    b = nodes["Principled BSDF"]

    def tex(img):
        node = nodes.new("ShaderNodeTexImage")
        node.image = img
        return node

    if albedo is not None:
        links.new(tex(albedo).outputs["Color"], b.inputs["Base Color"])
    if rough is not None:
        split = nodes.new("ShaderNodeSeparateColor")
        links.new(tex(rough).outputs["Color"], split.inputs["Color"])
        links.new(split.outputs["Green"], b.inputs["Roughness"])
    if normal is not None:
        nm = nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_strength
        links.new(tex(normal).outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], b.inputs["Normal"])
    if emit is not None:
        links.new(tex(emit).outputs["Color"], b.inputs["Emission Color"])
    if tile:
        TILES[material] = tile


def carbon_maps(size=256, tows=8):
    """2x2 twill weave: each tow is a rounded bundle of fine fibres."""
    y, x = np.mgrid[0:size, 0:size] / size * tows
    cx, cy = x.astype(int), y.astype(int)
    warp = ((cx + cy) % 4) < 2
    fx, fy = x - cx, y - cy
    across = np.where(warp, fx, fy)
    along = np.where(warp, fy, fx)
    bulge = np.sin(np.pi * across) ** 0.6 * (0.75 + 0.25 * np.sin(np.pi * along))
    fibre = 0.5 + 0.5 * np.sin(across * np.pi * 14)
    height = bulge + 0.08 * fibre
    shade = np.where(warp, 0.165, 0.075) * (0.55 + 0.45 * bulge) * (0.85 + 0.15 * fibre)
    albedo = np.stack([shade * 0.96, shade * 0.98, shade * 1.06], axis=-1)
    rough = np.where(warp, 0.22, 0.38) + 0.06 * fibre
    return (image("carbon_albedo", albedo), image("carbon_normal", normal_from_height(height, 2.2), True),
            image("carbon_rough", rough, True))


def brushed_maps(name, base, spread, seed, size=256):
    """Galvanised or brushed metal: long streaks and soft spangle."""
    rng = np.random.default_rng(seed)
    streak = np.repeat(rng.random((size, 1)), size, axis=1)
    streak = (streak + np.roll(streak, 1, 0)) * 0.5
    spangle = fbm(size, 12, seed + 3)
    rough = base + spread * (spangle - 0.5) * 2 + (streak - 0.5) * spread
    return (image(name + "_normal", normal_from_height(streak * 0.25 + spangle * 0.6, 1.4), True),
            image(name + "_rough", rough, True))


def bark_maps(size=256):
    y, x = np.mgrid[0:size, 0:size] / size
    wobble = fbm(size, 8, 41) * 0.35
    rings = np.abs(np.sin((y * 6 + wobble + 0.08 * np.abs(np.sin(x * np.pi * 12))) * np.pi))
    fibres = noise2(size, 64, 43)
    height = rings ** 0.45 + fibres * 0.25
    tone = (0.45 + 0.55 * rings ** 0.5) * (0.8 + 0.35 * fbm(size, 16, 47))
    albedo = tone[..., None] * np.array([0.36, 0.23, 0.13])
    return image("bark_albedo", albedo), image("bark_normal", normal_from_height(height, 3.0), True)


def rock_maps(size=512):
    ridged = 1 - np.abs(fbm(size, 6, 51, 5) * 2 - 1)
    y = np.mgrid[0:size, 0:size][0] / size
    strata = 0.5 + 0.5 * np.sin((y * 9 + fbm(size, 4, 53) * 2.2) * np.pi * 2)
    height = ridged * 1.6 + fbm(size, 32, 55) * 0.35 + strata * 0.2
    tone = 0.55 + 0.45 * fbm(size, 10, 57) + 0.18 * (strata - 0.5) - 0.3 * (1 - ridged) ** 2
    albedo = tone[..., None] * np.array([0.44, 0.24, 0.16])
    return image("rock_albedo", albedo), image("rock_normal", normal_from_height(height, 5.0), True)


def concrete_maps(size=256):
    grain = fbm(size, 32, 61)
    tone = 0.52 + (grain - 0.5) * 0.5
    albedo = tone[..., None] * np.array([0.95, 0.9, 0.86])
    return image("concrete_albedo", albedo), image("concrete_normal", normal_from_height(grain, 2.0), True)


FONT = {
    "A": "01110,10001,10001,11111,10001,10001,10001", "B": "11110,10001,11110,10001,10001,10001,11110",
    "C": "01110,10001,10000,10000,10000,10001,01110", "E": "11111,10000,11110,10000,10000,10000,11111",
    "H": "10001,10001,11111,10001,10001,10001,10001", "I": "11111,00100,00100,00100,00100,00100,11111",
    "K": "10001,10010,11100,10100,10010,10001,10001", "L": "10000,10000,10000,10000,10000,10000,11111",
    "M": "10001,11011,10101,10101,10001,10001,10001", "N": "10001,11001,10101,10011,10001,10001,10001",
    "O": "01110,10001,10001,10001,10001,10001,01110", "P": "11110,10001,10001,11110,10000,10000,10000",
    "R": "11110,10001,10001,11110,10100,10010,10001", "S": "01111,10000,01110,00001,00001,00001,11110",
    "T": "11111,00100,00100,00100,00100,00100,00100", "U": "10001,10001,10001,10001,10001,10001,01110",
    "Y": "10001,10001,01010,00100,00100,00100,00100", "D": "11110,10001,10001,10001,10001,10001,11110",
    "V": "10001,10001,10001,10001,10001,01010,00100", "G": "01110,10001,10000,10111,10001,10001,01110",
    "W": "10001,10001,10001,10101,10101,11011,10001", "F": "11111,10000,11110,10000,10000,10000,10000",
    "7": "11111,00001,00010,00100,01000,01000,01000", "1": "00100,01100,00100,00100,00100,00100,01110",
    "8": "01110,10001,01110,10001,10001,10001,01110", "0": "01110,10001,10011,10101,11001,10001,01110",
    "^": "00100,01110,10101,00100,00100,00100,00100", " ": "00000,00000,00000,00000,00000,00000,00000",
}


def dots(text):
    rows = [""] * 7
    for ch in text:
        for r, bits in enumerate(FONT[ch].split(",")):
            rows[r] += bits + "0"
    return np.array([[c == "1" for c in row[:-1]] for row in rows])


def led_sign(width=1024, height=256):
    """An LED matrix board: dim unlit diodes with amber, white and cyan lettering."""
    cell = 7
    cols, lines = width // cell, height // cell
    grid = np.zeros((lines, cols, 3))
    grid[:] = (0.035, 0.03, 0.028)
    for text, top, colour in (("TURBO RUSH COAST", 4, (1.0, 0.66, 0.16)), ("SUNSET HWY 1  ^^^", 15, (0.95, 0.97, 1.0)), ("KEEP RACING", 26, (0.3, 0.9, 1.0))):
        d = dots(text)
        left = (cols - d.shape[1]) // 2
        region = grid[top:top + 7, left:left + d.shape[1]]
        region[d[:region.shape[0], :region.shape[1]]] = colour
    big = np.repeat(np.repeat(grid, cell, axis=0), cell, axis=1)
    big = np.pad(big, ((0, height - big.shape[0]), (0, width - big.shape[1]), (0, 0)))
    y, x = np.mgrid[0:height, 0:width]
    dot = np.clip(1.6 - np.hypot(x % cell - 3, y % cell - 3) * 0.55, 0, 1)
    return image("led_sign", (big * dot[..., None])[::-1])


def plate(text="TURBO 77", name="plate", width=256, height=64):
    px = np.zeros((height, width, 3))
    px[:] = (0.86, 0.86, 0.82)
    px[:4], px[-4:], px[:, :4], px[:, -4:] = 0.08, 0.08, 0.08, 0.08
    d = np.repeat(np.repeat(dots(text), 6, axis=0), 5, axis=1)
    left, top = (width - d.shape[1]) // 2, (height - d.shape[0]) // 2
    px[top:top + d.shape[0], left:left + d.shape[1]][d] = (0.04, 0.05, 0.12)
    return image(name, px[::-1])


def project_uvs():
    """Box project every face of a textured material in metres, keeping explicit quads."""
    done = set()
    for o in bpy.context.scene.collection.objects:
        if o.type != "MESH" or o.data.name in done:
            continue
        mesh = o.data
        done.add(mesh.name)
        names = [m.name if m else "" for m in mesh.materials]
        if not any(n in TILES or n in EXPLICIT for n in names):
            continue
        layer = mesh.uv_layers.get("UVMap") or mesh.uv_layers.new(name="UVMap")
        for poly in mesh.polygons:
            tile = TILES.get(names[poly.material_index])
            if not tile:
                continue
            n = Vector(poly.normal)
            axis = max(range(3), key=lambda i: abs(n[i]))
            for loop in poly.loop_indices:
                p = mesh.vertices[mesh.loops[loop].vertex_index].co
                u, v = (p.y, p.z) if axis == 0 else (p.x, p.z) if axis == 1 else (p.x, p.y)
                layer.data[loop].uv = (u / tile, v / tile)
