"""Penalty Kings textures: match ball, kits, skin, turf, crowd atlas and LED boards.

Run through build_penalty.py (python3 with numpy + Pillow): penalty_textures.py <outdir>
Every map is generated here, so there are no third party image assets.
"""
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)


def save(name, arr):
    img = arr if isinstance(arr, Image.Image) else Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8))
    path = os.path.join(OUT, name)
    if name.endswith(".jpg"):
        if "_orm" in name:
            img = img.resize((img.width // 2, img.height // 2), Image.LANCZOS)
        elif "shirt_normal" in name:
            img = img.resize((768, 768), Image.LANCZOS)
        elif name.startswith("ball_"):
            img = img.resize((1536, 768), Image.LANCZOS)
        img.convert("RGB").save(path, quality=86, subsampling=0)
    else:
        img.save(path, optimize=True)


def font(size):
    for f in ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default(size)


def noise(h, w, cells_y, cells_x, seed=0):
    """Tileable value noise in 0..1."""
    r = np.random.default_rng(seed).random((cells_y, cells_x))
    y = np.arange(h) * cells_y / h
    x = np.arange(w) * cells_x / w
    y0, x0 = y.astype(int), x.astype(int)
    fy, fx = y - y0, x - x0
    fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
    a = r[np.ix_(y0 % cells_y, x0 % cells_x)]
    b = r[np.ix_(y0 % cells_y, (x0 + 1) % cells_x)]
    c = r[np.ix_((y0 + 1) % cells_y, x0 % cells_x)]
    d = r[np.ix_((y0 + 1) % cells_y, (x0 + 1) % cells_x)]
    return (a * (1 - fx) + b * fx) * (1 - fy[:, None]) + (c * (1 - fx) + d * fx) * fy[:, None]


def normal_from_height(height, strength):
    """OpenGL-style tangent space normal map from a height field (image rows run downward)."""
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * strength
    dy = (np.roll(height, 1, 0) - np.roll(height, -1, 0)) * 0.5 * strength
    n = np.stack([-dx, -dy, np.ones_like(height)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def orm(rough, metal=0.0):
    r = np.ones(rough.shape + (3,))
    r[..., 1] = rough
    r[..., 2] = metal
    return r


def rgb(c):
    return np.array(c, dtype=float) / 255.0


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------ match ball
def ball():
    W, H = 2048, 1024
    u = (np.arange(W) + 0.5) / W
    v = 1 - (np.arange(H) + 0.5) / H
    lon, lat = np.meshgrid(u * 2 * math.pi, (v - 0.5) * math.pi)

    def direction(lon, lat):
        return np.stack([np.cos(lat) * np.sin(lon), np.sin(lat), np.cos(lat) * np.cos(lon)], -1)

    phi = (1 + 5 ** 0.5) / 2
    pent = []
    for a in (-1, 1):
        for b in (-1, 1):
            pent += [(0, a, b * phi), (a, b * phi, 0), (a * phi, 0, b)]
    pent = np.array(pent, float)
    pent /= np.linalg.norm(pent, axis=1, keepdims=True)
    hexes = []
    edge = 2 / (1 + phi * phi) ** 0.5
    for i in range(12):
        for j in range(i + 1, 12):
            for k in range(j + 1, 12):
                if all(abs(np.linalg.norm(pent[a] - pent[c]) - edge) < 1e-3 for a, c in ((i, j), (j, k), (i, k))):
                    m = pent[i] + pent[j] + pent[k]
                    hexes.append(m / np.linalg.norm(m))
    centres = np.concatenate([pent, np.array(hexes)])
    planes = np.array([2.3274] * 12 + [2.2673] * 20)

    def warp(d):
        # Gently twisted seams, like a thermally bonded tournament ball.
        x, y, z = d[..., 0], d[..., 1], d[..., 2]
        off = np.stack([np.sin(7.3 * y + 1.1) * np.sin(5.1 * z), np.sin(6.7 * z + 0.4) * np.sin(5.9 * x), np.sin(7.1 * x + 2.0) * np.sin(5.3 * y)], -1)
        w = d + off * 0.045
        return w / np.linalg.norm(w, axis=-1, keepdims=True)

    def cells(d):
        best = np.full(d.shape[:-1], -9.0)
        second = best.copy()
        which = np.zeros(d.shape[:-1], int)
        for i, (c, p) in enumerate(zip(centres, planes)):
            s = (d @ c) / p
            better = s > best
            second = np.where(better, best, np.maximum(second, s))
            which = np.where(better, i, which)
            best = np.maximum(best, s)
        return best - second, which

    # icosahedral wave directions give an even micro dimple without pole pinching
    waves = np.concatenate([pent[:6], np.array(hexes)[:10]])

    def height(lon, lat):
        d = direction(lon, lat)
        gap, _ = cells(warp(d))
        groove = smooth(0.0006, 0.0075, gap)
        dim = sum(np.cos((d @ w) * 190 + i * 1.7) for i, w in enumerate(waves)) / 4.0
        return groove * 1.0 + np.clip(dim, -1, 1) * 0.07

    d = direction(lon, lat)
    wd = warp(d)
    gap, which = cells(wd)
    h0 = height(lon, lat)
    eps = 0.0016
    he = (height(lon + eps / np.maximum(np.cos(lat), 0.05), lat) - h0) / eps
    hn = (height(lon, lat + eps) - h0) / eps
    k = 0.012
    n = np.stack([-he * k, -hn * k, np.ones_like(h0)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    save("ball_normal.jpg", n * 0.5 + 0.5)

    colour = np.ones((H, W, 3)) * rgb((238, 240, 244))
    navy, gold, red, cyan = rgb((14, 24, 66)), rgb((226, 172, 52)), rgb((214, 32, 62)), rgb((20, 168, 208))
    metal = np.zeros((H, W))
    # a three bladed star sweeping out of every pentagon centre
    for i, c in enumerate(pent):
        t = np.cross(c, [0.31, 0.77, 0.55])
        t /= np.linalg.norm(t)
        b = np.cross(c, t)
        ang = np.arccos(np.clip(wd @ c, -1, 1))
        az = np.arctan2(wd @ b, wd @ t) + ang * 4.2 + i
        blade = 0.150 + 0.30 * np.maximum(0, np.cos(az * 1.5)) ** 10
        near = ang < 0.55
        outer = near & (ang < blade + 0.035)
        inner = near & (ang < blade)
        colour[outer] = gold
        metal[outer] = 0.75
        colour[inner] = navy
        metal[inner] = 0.0
        eye = near & (ang < 0.085)
        colour[eye] = red if i % 2 else cyan
        ring = near & (np.abs(ang - 0.105) < 0.012)
        colour[ring] = gold
        metal[ring] = 0.75
    # short accent dashes on the white hexagons
    for i, c in enumerate(hexes):
        t = np.cross(c, [0.11, 0.92, -0.37])
        t /= np.linalg.norm(t)
        b = np.cross(c, t)
        x, y, z = wd @ t, wd @ b, wd @ c
        arc = (z > 0.9) & (np.abs(np.hypot(x, y + 0.09) - 0.165) < 0.011) & (y > 0.02)
        colour[arc] = cyan if i % 2 else red
    seam = 1 - smooth(0.0008, 0.0042, gap)
    colour = colour * (1 - seam[..., None] * 0.72)
    colour *= (0.985 + 0.03 * noise(H, W, 180, 360, 3))[..., None]
    save("ball_albedo.jpg", colour)
    rough = np.where(seam > 0.4, 0.72, 0.27) + 0.08 * (noise(H, W, 260, 520, 5) - 0.5)
    rough[metal > 0] = 0.2
    save("ball_orm.jpg", orm(rough, metal * 0.8))


# ------------------------------------------------------------------ fabrics and people
def knit(h, w, pitch, seed):
    yy, xx = np.mgrid[0:h, 0:w]
    k = (np.sin(xx * 2 * math.pi / pitch) * 0.5 + 0.5) * (np.sin(yy * 2 * math.pi / pitch + np.sin(xx * math.pi / pitch) * 1.4) * 0.5 + 0.5)
    return k + noise(h, w, h // 3, w // 3, seed) * 0.35


def folds(h, w, seed, amount=1.0):
    """Soft creases that pull diagonally, stronger towards the waist."""
    yy, xx = np.mgrid[0:h, 0:w] / [[[h]], [[w]]]
    warp = noise(h, w, 5, 7, seed) * 2.2
    f = np.sin((yy * 9 + xx * 3 + warp) * 2 * math.pi) * noise(h, w, 7, 9, seed + 1) ** 2
    f += 0.6 * np.sin((yy * 17 - xx * 5 + warp * 1.6) * 2 * math.pi) * noise(h, w, 9, 11, seed + 2) ** 3
    return f * amount * (0.35 + 0.9 * yy)


def cloth(name, base_img, seed, fold=1.0, rough=0.62):
    a = np.asarray(base_img, float)[..., :3] / 255.0
    h, w = a.shape[:2]
    k = knit(h, w, 6, seed)
    f = folds(h, w, seed + 10, fold)
    shade = 0.94 + 0.08 * k + 0.09 * np.clip(f, -1, 1)
    save(name + "_albedo.jpg", a * shade[..., None])
    save(name + "_normal.jpg", normal_from_height(f * 5.0 + k * 0.55, 1.0))
    save(name + "_orm.jpg", orm(np.clip(rough + 0.12 * (noise(h, w, 64, 64, seed + 3) - 0.5) - 0.08 * k, 0.3, 1)))


def centred(draw, xy, text, size, fill, stroke=0, stroke_fill=None):
    draw.text(xy, text, font=font(size), fill=fill, anchor="mm", stroke_width=stroke, stroke_fill=stroke_fill)


KITS = {
    "Keeper": dict(shirt=(245, 104, 18), shirt2=(206, 58, 8), trim=(46, 16, 82), shorts=(30, 18, 60), socks=(245, 104, 18), number="1", name="WALL"),
    "Striker": dict(shirt=(176, 14, 40), shirt2=(128, 6, 30), trim=(255, 196, 66), shorts=(240, 237, 226), socks=(176, 14, 40), number="10", name="ARENA"),
}
# texture columns: u 0.25 = front centre, u 0.75 = back centre


def kits():
    W = H = 1024
    for tag, k in KITS.items():
        shirt = Image.new("RGB", (W, H), k["shirt"])
        d = ImageDraw.Draw(shirt)
        for x in range(0, W, 64):
            d.polygon([(x, 0), (x + 30, 0), (x - 34, H), (x - 64, H)], fill=k["shirt2"])
        # contrast side panels with piping
        for cx in (0, W // 2, W):
            d.polygon([(cx - 34, 250), (cx + 34, 250), (cx + 62, H), (cx - 62, H)], fill=k["trim"])
            d.line([(cx - 40, 250), (cx - 68, H)], fill=(255, 255, 255), width=6)
            d.line([(cx + 40, 250), (cx + 68, H)], fill=(255, 255, 255), width=6)
        # hem band and shoulder yoke
        d.rectangle([0, H - 44, W, H - 14], fill=k["trim"])
        d.rectangle([0, 0, W, 70], fill=k["trim"])
        d.rectangle([0, 76, W, 88], fill=(255, 255, 255))
        # front: crest, sponsor, small number
        fx = W // 4
        cx, cy = fx + 78, 300
        d.polygon([(cx - 36, cy - 40), (cx + 36, cy - 40), (cx + 32, cy + 16), (cx, cy + 46), (cx - 32, cy + 16)], fill=k["trim"], outline=(255, 255, 255), width=5)
        d.polygon([(cx - 20, cy + 6), (cx - 24, cy - 18), (cx - 8, cy - 6), (cx, cy - 24), (cx + 8, cy - 6), (cx + 24, cy - 18), (cx + 20, cy + 6)], fill=(255, 255, 255))
        centred(d, (fx, 450), "GAME ARENA", 40, (255, 255, 255), 3, k["trim"])
        centred(d, (fx - 74, 305), k["number"], 62, (255, 255, 255), 4, k["trim"])
        # back: name and big number
        bx = 3 * W // 4
        centred(d, (bx, 230), k["name"], 58, (255, 255, 255), 4, k["trim"])
        centred(d, (bx, 450), k["number"], 330 if len(k["number"]) < 2 else 250, k["trim"] if tag == "Striker" else (255, 255, 255), 9, (255, 255, 255) if tag == "Striker" else k["trim"])
        cloth(tag + "_shirt", shirt, 20 if tag == "Keeper" else 40)

        sleeve = Image.new("RGB", (512, 512), k["shirt"])
        d = ImageDraw.Draw(sleeve)
        d.rectangle([0, 452, 512, 512], fill=k["trim"])
        d.rectangle([0, 432, 512, 446], fill=(255, 255, 255))
        for x in (118, 394):
            d.rectangle([x - 14, 0, x + 14, 430], fill=k["trim"])
        cloth(tag + "_sleeve", sleeve, 60, 0.7)

        shorts = Image.new("RGB", (512, 512), k["shorts"])
        d = ImageDraw.Draw(shorts)
        for x in (0, 256, 512):
            d.rectangle([x - 20, 0, x + 20, 512], fill=k["trim"])
        d.rectangle([0, 482, 512, 500], fill=k["trim"])
        centred(d, (90, 400), k["number"], 70, k["trim"])
        cloth(tag + "_shorts", shorts, 80, 0.8, 0.55)

        sock = Image.new("RGB", (512, 512), k["socks"])
        d = ImageDraw.Draw(sock)
        for y in (18, 62):
            d.rectangle([0, y, 512, y + 26], fill=k["trim"])
        d.rectangle([0, 46, 512, 60], fill=(255, 255, 255))
        for x in range(0, 512, 16):
            d.line([(x, 0), (x, 512)], fill=tuple(int(c * 0.84) for c in k["socks"]), width=3)
        cloth(tag + "_sock", sock, 100, 0.25, 0.75)


def face(tag, tone, hair_colour, seed):
    W, H = 1024, 512
    base = np.ones((H, W, 3)) * rgb(tone)
    base *= (0.93 + 0.14 * noise(H, W, 60, 120, seed))[..., None]
    base *= (0.97 + 0.06 * noise(H, W, 200, 400, seed + 1))[..., None]
    img = Image.fromarray((np.clip(base, 0, 1) * 255).astype(np.uint8))
    # front of the head is u = 0.25; v runs from chin (bottom) to crown (top)
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx = W // 4
    hair = tuple(hair_colour)

    def y(vv):
        return int(H * (1 - vv))

    # stubble along the jaw
    r = random.Random(seed)
    for _ in range(2600):
        x = cx + r.gauss(0, 62)
        yy = y(0.24) + r.gauss(0, 24)
        d.point((x, yy), fill=hair + (110,))
    for s in (-1, 1):
        ex = cx + s * 50
        d.ellipse([ex - 30, y(0.60), ex + 30, y(0.50)], fill=(90, 45, 30, 70))
        d.ellipse([ex - 19, y(0.572), ex + 19, y(0.528)], fill=(236, 232, 226, 255))
        d.ellipse([ex - 9, y(0.573), ex + 9, y(0.527)], fill=(58, 32, 18, 255))
        d.ellipse([ex - 4, y(0.562), ex + 4, y(0.540)], fill=(6, 4, 3, 255))
        d.point((ex - 3, y(0.562)), fill=(255, 255, 255, 255))
        d.arc([ex - 21, y(0.585), ex + 21, y(0.52)], 185, 355, fill=(40, 20, 12, 255), width=4)
        d.line([(ex - s * 24, y(0.625)), (ex + s * 2, y(0.645)), (ex + s * 26, y(0.622))], fill=hair + (245,), width=9)
        d.ellipse([ex + s * 6 - 34, y(0.47), ex + s * 6 + 34, y(0.36)], fill=(190, 60, 40, 36))
    d.line([(cx - 9, y(0.52)), (cx - 12, y(0.425)), (cx, y(0.408)), (cx + 12, y(0.425))], fill=(105, 52, 34, 90), width=4)
    d.ellipse([cx - 30, y(0.345), cx + 30, y(0.295)], fill=(150, 62, 55, 210))
    d.line([(cx - 31, y(0.32)), (cx, y(0.325)), (cx + 31, y(0.32))], fill=(70, 24, 22, 230), width=4)
    layer = layer.filter(ImageFilter.GaussianBlur(0.9))
    img.paste(layer, (0, 0), layer)
    save(tag + "_face_albedo.jpg", img)


def surfaces():
    W = H = 512
    n = noise(H, W, 128, 128, 200) * 0.6 + noise(H, W, 40, 40, 201) * 0.4
    save("skin_normal.jpg", normal_from_height(n, 1.3))
    # hair strands
    s = noise(H, W, 18, 220, 210) * 0.7 + noise(H, W, 46, 300, 211) * 0.3
    save("hair_normal.jpg", normal_from_height(s, 4.0))
    for tag, c in (("Keeper", (72, 42, 24)), ("Striker", (34, 22, 16))):
        save(tag + "_hair_albedo.jpg", rgb(c) * (0.45 + 1.1 * s)[..., None])
    # latex keeper glove: foam palm with embossed ribs on the back
    glove = Image.new("RGB", (W, H), (222, 250, 40))
    d = ImageDraw.Draw(glove)
    d.rectangle([0, 410, W, H], fill=(22, 22, 34))
    d.rectangle([0, 392, W, 410], fill=(245, 245, 245))
    for x in (64, 320):
        d.rounded_rectangle([x, 40, x + 140, 330], 50, fill=(240, 244, 250))
        for yy in range(80, 300, 42):
            d.rounded_rectangle([x + 24, yy, x + 116, yy + 22], 11, fill=(255, 96, 20))
    centred(d, (384, 455), "ARENA", 44, (222, 250, 40))
    foam = noise(H, W, 170, 170, 220)
    save("glove_albedo.jpg", np.asarray(glove, float) / 255 * (0.92 + 0.14 * foam)[..., None])
    ribs = np.asarray(glove.convert("L").filter(ImageFilter.GaussianBlur(3)), float) / 255
    save("glove_normal.jpg", normal_from_height(ribs * 6 + foam * 1.2, 1.0))


# ------------------------------------------------------------------ turf
def turf():
    S = 1024  # covers 3 m
    r = random.Random(11)
    col = Image.new("RGB", (S, S), (128, 128, 128))
    hgt = Image.new("L", (S, S), 40)
    dc, dh = ImageDraw.Draw(col), ImageDraw.Draw(hgt)
    for _ in range(26000):
        x, y = r.random() * S, r.random() * S
        length = r.uniform(9, 26)
        a = r.gauss(-math.pi / 2, 0.75)
        ex, ey = x + math.cos(a) * length, y + math.sin(a) * length
        v = r.gauss(128, 30)
        warm = r.gauss(0, 9)
        c = (int(v + warm), int(v + 6), int(v - warm - 6))
        hh = int(min(255, max(0, r.gauss(150, 50))))
        for ox in (-S, 0, S):
            for oy in (-S, 0, S):
                if -30 < x + ox < S + 30 and -30 < y + oy < S + 30:
                    dc.line([(x + ox, y + oy), (ex + ox, ey + oy)], fill=c, width=2 if length < 18 else 3)
                    dh.line([(x + ox, y + oy), (ex + ox, ey + oy)], fill=hh, width=3)
    a = np.asarray(col, float) / 255
    a *= (0.9 + 0.2 * noise(S, S, 14, 14, 12))[..., None]
    a *= 0.5 / a.mean()
    save("turf_albedo.jpg", a)
    h = np.asarray(hgt.filter(ImageFilter.GaussianBlur(0.8)), float) / 255
    save("turf_normal.jpg", normal_from_height(h, 2.6))


# ------------------------------------------------------------------ crowd atlas
def crowd():
    """8 x 4 cells: rows 0-1 watching, rows 2-3 the same 16 fans celebrating."""
    C, SS = 192, 3
    atlas = Image.new("RGBA", (C * 8, C * 4), (0, 0, 0, 0))
    shirts = [(200, 16, 46), (232, 232, 236), (255, 184, 28), (0, 132, 61), (29, 79, 145), (106, 27, 154), (34, 40, 49), (227, 82, 5), (176, 14, 40), (245, 104, 18)]
    skins = [(241, 199, 163), (198, 134, 66), (141, 85, 36), (224, 172, 105), (104, 66, 44), (232, 184, 148)]
    hairs = [(20, 14, 10), (60, 38, 20), (130, 90, 45), (200, 165, 90), (80, 80, 84)]
    for who in range(16):
        r = random.Random(100 + who)
        shirt, skin, hair = r.choice(shirts), r.choice(skins), r.choice(hairs)
        second = r.choice(shirts)
        hat = r.random() < 0.3
        scarf = r.random() < 0.45
        long_hair = r.random() < 0.3
        for cheer in (0, 1):
            im = Image.new("RGBA", (C * SS, C * SS), (0, 0, 0, 0))
            d = ImageDraw.Draw(im)
            u = SS * C / 100.0

            def P(*pts):
                return [(x * u, y * u) for x, y in pts]

            def E(x, y, rx, ry, fill):
                d.ellipse([(x - rx) * u, (y - ry) * u, (x + rx) * u, (y + ry) * u], fill=fill)

            def limb(a, b, width, fill):
                d.line(P(a, b), fill=fill, width=int(width * u))
                E(a[0], a[1], width / 2, width / 2, fill)
                E(b[0], b[1], width / 2, width / 2, fill)

            dark = tuple(int(c * 0.7) for c in shirt)
            if cheer:
                style = who % 3
                for s in (-1, 1):
                    elbow = (50 + s * 33, 46 if style != 1 else 40)
                    hand = (50 + s * (28 if style == 0 else 37), 14 if style != 2 or s > 0 else 62)
                    limb((50 + s * 20, 60), elbow, 13, shirt)
                    limb(elbow, hand, 8.5, skin)
                    E(hand[0], hand[1], 5.6, 6.4, skin)
                if style == 1 or scarf:
                    d.line(P((13, 17), (87, 17)), fill=second, width=int(11 * u))
                    for x in range(18, 86, 14):
                        d.line(P((x, 12), (x, 22)), fill=(250, 250, 250), width=int(5 * u))
            # torso and shoulders
            d.polygon(P((23, 100), (24, 66), (33, 54), (43, 51), (57, 51), (67, 54), (76, 66), (77, 100)), fill=shirt)
            d.polygon(P((60, 52), (67, 54), (76, 66), (77, 100), (62, 100)), fill=dark)
            if not cheer:
                for s in (-1, 1):
                    limb((50 + s * 24, 62), (50 + s * 30, 86), 12, dark if s > 0 else shirt)
                    limb((50 + s * 30, 86), (50 + s * 8, 90), 8, skin)
            if who % 4 == 0:
                d.rectangle([33 * u, 68 * u, 67 * u, 75 * u], fill=second)
            limb((50, 46), (50, 55), 11, tuple(int(c * 0.8) for c in skin))
            if long_hair:
                E(50, 38, 17, 21, hair)
            E(50, 34, 13.5, 16, skin)
            E(55, 36, 8, 13, tuple(int(c * 0.86) for c in skin))
            E(50, 34, 10, 15, skin)
            d.pieslice([36 * u, 16 * u, 64 * u, 46 * u], 180, 360, fill=second if hat else hair)
            if hat:
                d.rectangle([35 * u, 29 * u, 65 * u, 32.5 * u], fill=second)
            for s in (-1, 1):
                E(50 + s * 5.4, 34.5, 1.8, 1.5, (30, 18, 14))
            if cheer:
                E(50, 43.5, 4.5, 4.2, (60, 16, 16))
            else:
                d.line(P((46, 43), (54, 43)), fill=(110, 50, 44), width=int(1.6 * u))
            if scarf and not cheer:
                d.line(P((38, 52), (50, 60), (62, 52)), fill=second, width=int(7 * u))
                d.line(P((55, 58), (58, 84)), fill=second, width=int(7 * u))
            # light from the floodlights above: brighter heads and shoulders
            a = np.asarray(im, float)
            ramp = np.linspace(1.12, 0.62, a.shape[0])[:, None, None]
            a[..., :3] = np.clip(a[..., :3] * ramp, 0, 255)
            im = Image.fromarray(a.astype(np.uint8)).resize((C, C), Image.LANCZOS)
            atlas.paste(im, ((who % 8) * C, (cheer * 2 + who // 8) * C))
    # bleed colour under transparent pixels so mipmaps have no dark fringes
    a = np.asarray(atlas).copy()
    blur = np.asarray(atlas.filter(ImageFilter.GaussianBlur(3))).astype(float)
    empty = a[..., 3] < 8
    al = np.maximum(blur[..., 3:4], 1)
    a[..., :3][empty] = blur[..., :3][empty]
    save("crowd_atlas.png", Image.fromarray(a))


# ------------------------------------------------------------------ LED boards
def boards():
    W, H = 2048, 128
    img = Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img)
    panels = [("GAME ARENA", (8, 20, 90), (30, 90, 220), (255, 255, 255)), ("PENALTY KINGS", (70, 6, 30), (190, 18, 60), (255, 214, 90)),
              ("CHAMPIONS NIGHT", (2, 40, 34), (0, 140, 104), (255, 255, 255)), ("SHOOT TO WIN", (40, 8, 80), (130, 40, 200), (120, 240, 255))]
    pw = W // len(panels)
    for i, (text, c0, c1, ink) in enumerate(panels):
        x0 = i * pw
        for x in range(pw):
            t = x / pw
            m = math.sin(t * math.pi)
            d.line([(x0 + x, 0), (x0 + x, H)], fill=tuple(int(a + (b - a) * m) for a, b in zip(c0, c1)))
        for s in (26, pw - 66):
            for j in range(2):
                xx = x0 + s + j * 20
                d.polygon([(xx, 34), (xx + 16, 64), (xx, 94), (xx + 8, 94), (xx + 24, 64), (xx + 8, 34)], fill=ink)
        size = 58
        while d.textlength(text, font=font(size)) > pw - 150:
            size -= 2
        centred(d, (x0 + pw // 2, 66), text, size, ink)
    a = np.asarray(img, float) / 255
    yy, xx = np.mgrid[0:H, 0:W]
    dots = 0.72 + 0.28 * ((np.sin(xx * math.pi / 2) ** 2) * (np.sin(yy * math.pi / 2) ** 2)) * 1.8
    save("led_ads.jpg", np.clip(a * dots[..., None], 0, 1))


ball()
kits()
face("Keeper", (222, 164, 122), (70, 40, 22), 5)
face("Striker", (164, 108, 74), (28, 18, 12), 9)
surfaces()
turf()
crowd()
boards()
print("textures written to", OUT)
