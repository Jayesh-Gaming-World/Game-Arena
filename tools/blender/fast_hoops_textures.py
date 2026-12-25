"""Procedural PBR texture maps for the Fast Hoops ball and court (numpy + Pillow).

Ball maps are equirectangular, matching Blender's UV sphere. Court maps cover the game-space
rectangle COURT_BOUNDS, with image column = x and image row = z. The shooter looks toward +z
(screen right is -x), so lettering is drawn upright and then turned 180 degrees.
"""

import math
import os

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

COURT_BOUNDS = (-7.2, 7.2, -1.7, 16.5)
FONTS = [
    "/usr/share/fonts/truetype/sand-box/google/Barlow Condensed/BarlowCondensed-Black.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Black.ttf",
]


def font(size):
    for path in FONTS:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def hash01(*ints):
    value = np.zeros_like(ints[0], dtype=np.uint64) + np.uint64(1469598103)
    for n, k in enumerate(ints):
        value ^= (k.astype(np.int64).astype(np.uint64) + np.uint64(1000003 * (n + 1))) * np.uint64(2654435761)
        value = (value * np.uint64(1274126177)) & np.uint64(0xFFFFFFFF)
        value ^= value >> np.uint64(13)
    return (value & np.uint64(0xFFFFFF)).astype(np.float32) / float(0xFFFFFF)


def smooth_noise(height, width, cell_y, cell_x, seed):
    rng = np.random.default_rng(seed)
    small = rng.random((int(height / cell_y) + 2, int(width / cell_x) + 2)).astype(np.float32)
    image = Image.fromarray(small, mode="F")
    size = (int(small.shape[1] * cell_x), int(small.shape[0] * cell_y))
    return np.asarray(image.resize(size, Image.BICUBIC), dtype=np.float32)[:height, :width]


def normal_from_height(h, strength_x, strength_y, wrap_x=False):
    if wrap_x:
        dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5
    else:
        dx = np.gradient(h, axis=1)
    dy = np.gradient(h, axis=0)
    # glTF (OpenGL) convention: +X along u, +Y toward the top of the image.
    nx = -dx * strength_x
    ny = dy * strength_y
    nz = np.ones_like(h)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / length, ny / length, nz / length], axis=-1) * 0.5 + 0.5


# ------------------------------------------------------------------ ball ----

def pebbles(points, frequency):
    """Worley cell noise in 3D, so the pebbling stays even all the way to the poles."""
    p = points * frequency
    base = np.floor(p).astype(np.int64)
    f1 = np.full(p.shape[:-1], 9.0, dtype=np.float32)
    for ox in (-1, 0, 1):
        for oy in (-1, 0, 1):
            for oz in (-1, 0, 1):
                cx, cy, cz = base[..., 0] + ox, base[..., 1] + oy, base[..., 2] + oz
                dx = cx + 0.15 + 0.7 * hash01(cx, cy, cz) - p[..., 0]
                dy = cy + 0.15 + 0.7 * hash01(cy, cz, cx) - p[..., 1]
                dz = cz + 0.15 + 0.7 * hash01(cz, cx, cy) - p[..., 2]
                np.minimum(f1, (dx * dx + dy * dy + dz * dz).astype(np.float32), out=f1)
    d = np.sqrt(f1)
    return np.clip(1.0 - (d / 0.62) ** 2.4, 0.0, 1.0)


def seam_distance(curves, width, height):
    """Angular distance from every texel to the nearest channel, splatted around each sample."""
    reach = 0.085
    dist = np.full((height, width), reach, dtype=np.float32)
    lat = (0.5 - (np.arange(height) + 0.5) / height) * math.pi
    lon = ((np.arange(width) + 0.5) / width - 0.5) * math.tau
    half_rows = int(math.ceil(reach / math.pi * height)) + 1
    for curve in curves:
        for i, a in enumerate(curve):
            b = curve[(i + 1) % len(curve)]
            for step in range(3):
                t = step / 3.0
                gx, gy, gz = (a[k] + (b[k] - a[k]) * t for k in range(3))
                # Blender sphere space: (x, -z, y).
                sx, sy, sz = gx, -gz, gy
                n = math.sqrt(sx * sx + sy * sy + sz * sz)
                sx, sy, sz = sx / n, sy / n, sz / n
                slat, slon = math.asin(max(-1.0, min(1.0, sz))), math.atan2(sy, sx)
                row = int((0.5 - slat / math.pi) * height)
                r0, r1 = max(0, row - half_rows), min(height, row + half_rows + 1)
                cos_lat = max(0.02, math.cos(min(math.pi / 2, abs(slat) + reach)))
                half_cols = min(width // 2, int(math.ceil(reach / cos_lat / math.tau * width)) + 1)
                col = int((slon / math.tau + 0.5) * width)
                cols = np.arange(col - half_cols, col + half_cols) % width
                cl = np.cos(lat[r0:r1])[:, None]
                x = cl * np.cos(lon[cols])[None, :]
                y = cl * np.sin(lon[cols])[None, :]
                z = np.sin(lat[r0:r1])[:, None]
                chord = np.sqrt((x - sx) ** 2 + (y - sy) ** 2 + (z - sz) ** 2).astype(np.float32)
                region = np.ix_(np.arange(r0, r1), cols)
                dist[region] = np.minimum(dist[region], chord)
    return dist


def ball_lettering(width, height):
    """Gold foil wordmark on two opposite panels."""
    mask = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(mask)
    for u in (0.125, 0.625):
        cx = u * width
        draw.text((cx, height * 0.37), "FAST HOOPS", font=font(int(height * 0.092)), fill=255, anchor="mm")
        draw.text((cx, height * 0.43), "OFFICIAL GAME BALL", font=font(int(height * 0.028)), fill=255, anchor="mm")
        r = height * 0.026
        cy = height * 0.60
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=255, width=4)
        draw.line((cx - r, cy, cx + r, cy), fill=255, width=3)
        draw.line((cx, cy - r, cx, cy + r), fill=255, width=3)
        draw.text((cx, height * 0.655), "SIZE 7  \u2022  29.5", font=font(int(height * 0.026)), fill=255, anchor="mm")
    return np.asarray(mask.filter(ImageFilter.GaussianBlur(0.6)), dtype=np.float32) / 255.0


def ball_images(curves, width=2048, height=1024):
    lat = (0.5 - (np.arange(height) + 0.5) / height) * math.pi
    lon = ((np.arange(width) + 0.5) / width - 0.5) * math.tau
    points = np.stack([
        np.cos(lat)[:, None] * np.cos(lon)[None, :],
        np.cos(lat)[:, None] * np.sin(lon)[None, :],
        np.repeat(np.sin(lat)[:, None], width, axis=1),
    ], axis=-1).astype(np.float32)

    grain = pebbles(points, 34.0)
    fine = pebbles(points + 3.1, 92.0)
    mottle = pebbles(points + 7.7, 5.0)
    dist = seam_distance(curves, width, height)
    channel_half = 0.027
    groove = np.clip((channel_half - dist) / 0.006 + 0.5, 0.0, 1.0)
    shoulder = np.exp(-((dist - channel_half - 0.012) / 0.011) ** 2)
    foil = ball_lettering(width, height) * (1.0 - groove)

    tone = (grain - 0.55)[..., None]
    orange = np.array([0.80, 0.34, 0.085]) + tone * np.array([0.17, 0.10, 0.035])
    orange += (mottle - 0.5)[..., None] * np.array([0.055, 0.028, 0.008])
    orange += (fine - 0.5)[..., None] * np.array([0.05, 0.03, 0.012])
    orange *= (1.0 - 0.14 * shoulder)[..., None]
    black = np.array([0.032, 0.022, 0.018]) + (fine * 0.028)[..., None]
    albedo = orange * (1 - groove[..., None]) + black * groove[..., None]
    gold = np.array([1.0, 0.86, 0.48]) + tone * 0.12
    albedo = albedo * (1 - foil[..., None]) + gold * foil[..., None]

    bevel = np.clip((channel_half + 0.012 - dist) / 0.018, 0.0, 1.0)
    bevel = bevel * bevel * (3 - 2 * bevel)
    h = (grain * 1.0 + fine * 0.18) * (1 - groove) * (1 - 0.65 * foil) - bevel * 3.4 + shoulder * 0.35
    stretch = np.clip(1.0 / np.maximum(np.cos(lat), 0.12), 1.0, 8.0).astype(np.float32)
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5 * stretch[:, None]
    dy = np.gradient(h, axis=0)
    nx, ny, nz = -dx * 0.95, dy * 0.95, np.ones_like(h)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal = np.stack([nx / length, ny / length, nz / length], axis=-1) * 0.5 + 0.5

    rough = 0.56 - grain * 0.14 + groove * 0.20
    rough = rough * (1 - foil) + 0.26 * foil
    orm = np.stack([np.ones_like(rough), rough, foil * 0.45], axis=-1)
    # Blender image rows run bottom-up.
    return tuple(np.clip(a, 0, 1)[::-1].astype(np.float32) for a in (albedo, normal, orm))


# ----------------------------------------------------------------- court ----

def court_images(px=140):
    min_x, max_x, min_z, max_z = COURT_BOUNDS
    width, height = int(round((max_x - min_x) * px)), int(round((max_z - min_z) * px))
    rng = np.random.default_rng(23)

    def X(x):
        return (x - min_x) * px

    def Z(z):
        return (z - min_z) * px

    # Maple strip flooring with staggered boards.
    board_w = int(round(0.17 * px))
    wood = np.zeros((height, width, 3), dtype=np.float32)
    h = np.zeros((height, width), dtype=np.float32)
    rough = np.zeros((height, width), dtype=np.float32)
    grain = smooth_noise(height, width, 90, 2.2, 3) - 0.5
    grain2 = smooth_noise(height, width, 34, 5, 4) - 0.5
    figure = smooth_noise(height, width, 160, 26, 5) - 0.5
    pale, honey, amber = np.array([0.86, 0.66, 0.42]), np.array([0.78, 0.54, 0.30]), np.array([0.66, 0.42, 0.21])
    for x in range(0, width, board_w):
        z = -int(rng.random() * 2.5 * px)
        while z < height:
            length = int((0.9 + rng.random() * 2.1) * px)
            z0, z1 = max(0, z), min(height, z + length)
            if z1 > z0:
                t = rng.random()
                tone = pale + (honey - pale) * min(1.0, t * 1.6) if t < 0.8 else amber
                wood[z0:z1, x:x + board_w] = tone * (0.93 + rng.random() * 0.13)
                h[z0:z1, x:x + 2] = -1.0
                h[z0:min(z0 + 2, height), x:x + board_w] = -1.0
                rough[z0:z1, x:x + board_w] = 0.20 + rng.random() * 0.07
            z += length
    seam = h < 0
    wood *= 1.0 + (grain * 0.22 + grain2 * 0.12 + figure * 0.14)[..., None]
    wood[seam] *= 0.72

    def layer():
        return Image.new("L", (width, height), 0)

    def arr(image):
        return np.asarray(image, dtype=np.float32) / 255.0

    def paint(mask, color, opacity=1.0, keep_grain=0.35):
        nonlocal wood
        m = (arr(mask) * opacity)[..., None]
        tint = np.array(color, dtype=np.float32) / 255.0 * (1.0 + (grain * 0.2 + figure * 0.1)[..., None] * keep_grain)
        wood = wood * (1 - m) + tint * m

    navy, orange, cream, gold = (17, 37, 82), (226, 108, 34), (255, 250, 236), (255, 196, 84)
    baseline, side = 13.35, 6.72

    # Painted aprons, key and centre logo.
    apron = layer()
    d = ImageDraw.Draw(apron)
    d.rectangle((0, 0, X(-side), height), fill=255)
    d.rectangle((X(side), 0, width, height), fill=255)
    d.rectangle((0, Z(baseline), width, height), fill=255)
    paint(apron, navy, 0.96)

    key = layer()
    d = ImageDraw.Draw(key)
    d.rectangle((X(-2.45), Z(7.4), X(2.45), Z(baseline)), fill=255)
    paint(key, navy, 0.93)
    cap = layer()
    d = ImageDraw.Draw(cap)
    d.pieslice((X(-1.83), Z(7.4 - 1.83), X(1.83), Z(7.4 + 1.83)), 180, 360, fill=255)
    paint(cap, orange, 0.92)

    lines = layer()
    d = ImageDraw.Draw(lines)
    lw = int(0.07 * px)

    def line(x0, z0, x1, z1, w=lw):
        d.line((X(x0), Z(z0), X(x1), Z(z1)), fill=255, width=w)

    def arc(cx, cz, r, a0, a1, w=lw):
        d.arc((X(cx - r) - w / 2, Z(cz - r) - w / 2, X(cx + r) + w / 2, Z(cz + r) + w / 2), a0, a1, fill=255, width=w)

    for x in (-side, side):
        line(x, min_z, x, baseline, int(0.1 * px))
    line(-side, baseline, side, baseline, int(0.1 * px))
    for x in (-2.45, 2.45):
        line(x, 7.4, x, baseline)
    line(-2.45, 7.4, 2.45, 7.4)
    line(-1.8, 0.1, 1.8, 0.1)
    arc(0, 0.1, 1.83, 0, 360)
    arc(0, 7.4, 1.83, 180, 360)
    for k in range(8):
        arc(0, 7.4, 1.83, k * 22.5 + 4, k * 22.5 + 16)
    for x in (-2.45, 2.45):
        out = -0.22 if x < 0 else 0.22
        for z in (8.4, 9.3, 10.25, 11.2):
            line(x, z, x + out, z, int(0.09 * px))
    # Restricted area under the hoop and the three-point line (matches the gameplay geometry).
    arc(0, 12.2, 1.25, 180, 360)
    for x in (-1.25, 1.25):
        line(x, 12.2, x, 12.75)
    radius, corner = 6.35, 6.15
    join_z = 12.2 - math.sqrt(radius * radius - corner * corner)
    for x in (-corner, corner):
        line(x, join_z, x, baseline, int(0.11 * px))
    a = math.degrees(math.acos(corner / radius))
    arc(0, 12.2, radius, 180 + a, 360 - a, int(0.11 * px))
    paint(lines, cream, 1.0, 0.1)

    def stamp(text, size, cx, cz, color, turn=180, tracking=0, outline=None):
        f = font(int(size * px))
        widths = [f.getlength(c) for c in text]
        total = sum(widths) + tracking * px * (len(text) - 1)
        tile = Image.new("L", (int(total) + 40, int(size * px * 1.5)), 0)
        edge = tile.copy()
        td, ed = ImageDraw.Draw(tile), ImageDraw.Draw(edge)
        x = 20
        for c, w in zip(text, widths):
            td.text((x, tile.height / 2), c, font=f, fill=255, anchor="lm")
            ed.text((x, tile.height / 2), c, font=f, fill=255, anchor="lm", stroke_width=int(size * px * 0.06), stroke_fill=255)
            x += w + tracking * px
        for image, col in ((edge, outline), (tile, color)):
            if col is None:
                continue
            turned = image.rotate(turn, expand=True, resample=Image.BICUBIC)
            full = layer()
            full.paste(turned, (int(X(cx) - turned.width / 2), int(Z(cz) - turned.height / 2)))
            paint(full, col, 1.0, 0.12)

    # Centre-court emblem: basketball roundel with the wordmark across it.
    cz = 4.55
    disc = layer()
    ImageDraw.Draw(disc).ellipse((X(-1.5), Z(cz - 1.5), X(1.5), Z(cz + 1.5)), fill=255)
    paint(disc, navy, 0.97)
    ball = layer()
    ImageDraw.Draw(ball).ellipse((X(-1.28), Z(cz - 1.28), X(1.28), Z(cz + 1.28)), fill=255)
    paint(ball, orange, 0.97)
    seams = layer()
    d = ImageDraw.Draw(seams)
    d.line((X(-1.28), Z(cz), X(1.28), Z(cz)), fill=255, width=int(0.055 * px))
    d.line((X(0), Z(cz - 1.28), X(0), Z(cz + 1.28)), fill=255, width=int(0.055 * px))
    for x, a0, a1 in ((-1.7, -48, 48), (1.7, 132, 228)):
        d.arc((X(x - 1.15), Z(cz - 1.15), X(x + 1.15), Z(cz + 1.15)), a0, a1, fill=255, width=int(0.055 * px))
    paint(seams, (52, 24, 8), 0.95, 0.1)
    ring = layer()
    d = ImageDraw.Draw(ring)
    for r in (1.5, 1.3):
        d.ellipse((X(-r), Z(cz - r), X(r), Z(cz + r)), outline=255, width=int(0.045 * px))
    paint(ring, gold, 1.0, 0.1)
    band = layer()
    ImageDraw.Draw(band).rounded_rectangle((X(-2.25), Z(cz - 0.44), X(2.25), Z(cz + 0.44)), radius=int(0.1 * px), fill=255)
    paint(band, navy, 0.98)
    trim = layer()
    ImageDraw.Draw(trim).rounded_rectangle((X(-2.18), Z(cz - 0.37), X(2.18), Z(cz + 0.37)), radius=int(0.07 * px), outline=255, width=int(0.035 * px))
    paint(trim, gold, 1.0, 0.1)
    stamp("FAST HOOPS", 0.64, 0, cz, cream, tracking=0.035)

    # Baseline and sideline lettering.
    stamp("FAST HOOPS", 1.05, 0, 14.5, cream, tracking=0.2, outline=orange)
    stamp("GAME ARENA", 0.42, -4.9, 14.4, gold, tracking=0.05)
    stamp("GAME ARENA", 0.42, 4.9, 14.4, gold, tracking=0.05)
    stamp("FAST HOOPS", 0.34, 0, 7.95, gold, tracking=0.12)

    # Baked ambient occlusion: stanchion base and the edges against the boards.
    xs = np.linspace(min_x, max_x, width, dtype=np.float32)[None, :]
    zs = np.linspace(min_z, max_z, height, dtype=np.float32)[:, None]
    base = np.sqrt((np.maximum(np.abs(xs) - 0.45, 0)) ** 2 + (np.maximum(np.abs(zs - 13.45) - 0.48, 0)) ** 2)
    ao = 1.0 - 0.55 * np.exp(-(base / 0.32) ** 2)
    edge = np.minimum(xs - min_x, max_x - xs)
    ao *= 1.0 - 0.35 * np.exp(-(np.minimum(edge, max_z - zs) / 0.35) ** 2)
    # Light falls off toward the far corners and the end behind the shooter.
    ao *= 1.0 - 0.16 * np.clip((np.abs(xs) - 3.2) / 4.0, 0, 1)
    wood *= ao[..., None]

    scuff = smooth_noise(height, width, 46, 46, 9) - 0.5
    rough = rough + scuff * 0.07
    rough[seam] = 0.5
    wave = smooth_noise(height, width, 70, board_w, 11)
    normal = normal_from_height(h * 0.55 + grain * 0.18 + wave * 1.6, 0.5, 0.5)
    half = (width // 2, height // 2)
    normal = np.asarray(Image.fromarray((normal * 255).astype(np.uint8)).resize(half, Image.LANCZOS), dtype=np.float32) / 255.0
    orm = np.stack([ao.astype(np.float32) * np.ones_like(rough), rough, np.zeros_like(rough)], axis=-1)
    return tuple(np.clip(a, 0, 1)[::-1].astype(np.float32) for a in (wood, normal, orm))
