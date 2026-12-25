"""Procedural PBR maps for Cricket Smash. Run before build_cricket.py:

    python3 tools/blender/cricket_textures.py

Writes the ground, pitch and boundary-board maps to client/assets/cricket and the
model maps (embedded into the .glb files by build_cricket.py) to tools/blender/cricket-src.
"""
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "cricket-src")
OUT = os.path.join(HERE, "..", "..", "client", "assets", "cricket")
rng = np.random.default_rng(1877)


def font(size, italic=False):
    name = "DejaVuSans-BoldOblique.ttf" if italic else "DejaVuSans-Bold.ttf"
    return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/" + name, size)


def noise(h, w, cell_y, cell_x=None):
    """Smooth tileable value noise in [-1, 1]."""
    cell_x = cell_x or cell_y
    gh, gw = max(1, h // cell_y), max(1, w // cell_x)
    grid = rng.random((gh, gw)) * 2 - 1
    y, x = np.arange(h) * gh / h, np.arange(w) * gw / w
    y0, x0 = y.astype(int), x.astype(int)
    fy, fx = y - y0, x - x0
    fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
    y1, x1 = (y0 + 1) % gh, (x0 + 1) % gw
    a = grid[y0][:, x0] * (1 - fx) + grid[y0][:, x1] * fx
    b = grid[y1][:, x0] * (1 - fx) + grid[y1][:, x1] * fx
    return a * (1 - fy)[:, None] + b * fy[:, None]


def normal_map(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack((-dx, dy, np.ones_like(height)))
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8))


def rgb(arr):
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def orm(rough):
    """glTF occlusion / roughness / metal packing."""
    h, w = rough.shape
    a = np.zeros((h, w, 3))
    a[..., 0] = 255
    a[..., 1] = rough * 255
    return rgb(a)


def save(img, folder, name, quality=90):
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, name)
    if name.endswith(".jpg"):
        img.convert("RGB").save(path, quality=quality, optimize=True)
    else:
        img.save(path, optimize=True)
    print("WROTE", name, os.path.getsize(path))


def willow():
    h, w = 1024, 256
    x = np.linspace(0, 1, w)[None, :].repeat(h, 0)
    warp = noise(h, w, 256, 64) * 0.035 + noise(h, w, 64, 32) * 0.008
    u = x + warp
    grain = np.zeros((h, w))
    pos = 0.04
    while pos < 1:
        width = rng.uniform(0.004, 0.010)
        grain += np.exp(-((u - pos) / width) ** 2) * rng.uniform(0.55, 1.0)
        pos += rng.uniform(0.075, 0.12)
    fibre = noise(h, w, 24, 2) * 0.6 + noise(h, w, 6, 1) * 0.4
    fleck = noise(h, w, 4, 2)
    base = np.array([226, 189, 128], float)
    col = base + (noise(h, w, 200, 90) * 9)[..., None] * np.array([1, 0.9, 0.7])
    col -= grain[..., None] * np.array([52, 56, 50])
    col += (fibre * 9)[..., None] * np.array([1, 0.85, 0.6])
    col -= (np.clip(fleck - 0.55, 0, 1) * 60)[..., None]
    save(rgb(col), SRC, "willow.jpg", 92)
    height = -grain * 0.6 + fibre * 0.25
    save(normal_map(height, 0.7), SRC, "willow_n.png")
    save(orm(np.clip(0.36 + grain * 0.18 + fibre * 0.05, 0, 1)), SRC, "willow_r.png")


def stickers():
    # Main face label, read bottom-to-top like a real bat.
    img = Image.new("RGB", (640, 256), (164, 8, 24))
    d = ImageDraw.Draw(img)
    d.polygon([(0, 0), (190, 0), (120, 256), (0, 256)], fill=(10, 20, 62))
    d.polygon([(190, 0), (224, 0), (154, 256), (120, 256)], fill=(242, 184, 52))
    d.text((414, 92), "ARENA", font=font(88, True), fill=(255, 255, 255), anchor="mm")
    d.text((414, 180), "SMASH  PRO", font=font(46, True), fill=(255, 205, 80), anchor="mm")
    d.regular_polygon((82, 128, 56), 5, fill=(242, 184, 52))
    d.text((82, 130), "7★", font=font(40), fill=(10, 20, 62), anchor="mm")
    d.rectangle([0, 0, 639, 255], outline=(242, 184, 52), width=10)
    save(img, SRC, "sticker.jpg", 92)
    toe = Image.new("RGB", (512, 128), (10, 20, 62))
    d = ImageDraw.Draw(toe)
    for i in range(-2, 14):
        d.polygon([(i * 44, 128), (i * 44 + 22, 128), (i * 44 + 66, 0), (i * 44 + 44, 0)], fill=(176, 10, 28))
    d.rectangle([96, 26, 416, 102], fill=(242, 184, 52))
    d.text((256, 66), "GRAND SLAM", font=font(34, True), fill=(10, 20, 62), anchor="mm")
    save(toe, SRC, "toe.jpg", 92)


def grip():
    s = 256
    y, x = np.mgrid[0:s, 0:s] / s
    chevron = np.abs(((x * 4) % 1) - 0.5) * 2
    ribs = 0.5 + 0.5 * np.cos((y * 16 + chevron * 1.6) * 2 * np.pi)
    ribs = ribs ** 0.6 + noise(s, s, 3) * 0.08
    col = np.array([18, 18, 24], float) + (ribs * 30)[..., None]
    col[((y * 4) % 1) < 0.05] = (190, 24, 40)
    save(rgb(col), SRC, "grip.jpg")
    save(normal_map(ribs, 3.0), SRC, "grip_n.png")


def ball():
    w, h = 1024, 512
    lat = (0.5 - (np.arange(h) + 0.5) / h) * 180  # degrees, row 0 = north
    lat = lat[:, None].repeat(w, 1)
    pores = noise(h, w, 4) * 0.55 + noise(h, w, 2) * 0.45
    cloud = noise(h, w, 64)
    col = np.array([136, 6, 18], float) + (cloud * 14)[..., None] * np.array([1, 0.2, 0.2])
    col += (pores * 7)[..., None] * np.array([1, 0.35, 0.35])
    # recessed quarter seam at right angles to the main seam
    lon = (np.arange(w) + 0.5) / w * 360
    lon = lon[None, :].repeat(h, 0)
    quarter = (np.exp(-((lon - 90) / 0.8) ** 2) * (lat > 8) + np.exp(-((lon - 270) / 0.8) ** 2) * (lat < -8))
    col *= (1 - quarter * 0.5)[..., None]
    height = pores * 0.18 - quarter * 1.6
    seam = np.exp(-(lat / 3.2) ** 2)
    col = col * (1 - seam[..., None] * 0.35)
    height += seam * 2.2
    thread = np.zeros((h, w))
    img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(img)
    for row, off in enumerate((12.6, 8.2, 3.4)):
        for sign in (1, -1):
            yy = (0.5 - sign * off / 180) * h
            n = 84
            for k in range(n):
                xx = (k + 0.5 * (row % 2)) * w / n
                d.line([(xx, yy + 5 * sign), (xx + 7, yy - 5 * sign)], fill=255, width=4)
    thread = np.asarray(img.filter(ImageFilter.GaussianBlur(0.8)), float) / 255
    col = col * (1 - thread[..., None]) + np.array([238, 228, 204]) * thread[..., None]
    height += thread * 2.0
    stamp = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(stamp)
    for cx in (w * 0.25, w * 0.75):
        d.text((cx, h * 0.33), "ARENA", font=font(40, True), fill=255, anchor="mm")
        d.text((cx, h * 0.40), "★ MATCH ★", font=font(17), fill=255, anchor="mm")
    st = np.asarray(stamp, float) / 255
    col = col * (1 - st[..., None]) + np.array([232, 182, 78]) * st[..., None]
    save(rgb(col), SRC, "ball.jpg", 93)
    save(normal_map(height, 0.9), SRC, "ball_n.png")
    rough = np.clip(0.2 + pores * 0.05 + thread * 0.45 + seam * 0.1 + st * 0.05, 0, 1)
    save(orm(rough), SRC, "ball_r.png")


def stump_band():
    img = Image.new("RGB", (512, 128), (12, 24, 72))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 511, 12], fill=(242, 184, 52))
    d.rectangle([0, 115, 511, 127], fill=(242, 184, 52))
    for cx in (128, 384):
        d.text((cx, 52), "ARENA", font=font(52, True), fill=(255, 255, 255), anchor="mm")
        d.text((cx, 94), "CRICKET SMASH", font=font(19), fill=(255, 205, 80), anchor="mm")
    save(img, SRC, "band.jpg", 92)


def rope():
    s = 256
    y, x = np.mgrid[0:s, 0:s] / s
    braid = np.abs(np.sin((x * 8 + y * 4) * np.pi)) * np.where((y * 8 % 1) < 0.5, 1, 0.8)
    braid2 = np.abs(np.sin((x * 8 - y * 4) * np.pi)) * np.where((y * 8 % 1) >= 0.5, 1, 0.8)
    height = np.maximum(braid, braid2) + noise(s, s, 3) * 0.15
    col = np.array([238, 236, 228], float) - ((1 - np.clip(height, 0, 1)) * 66)[..., None]
    save(rgb(col), SRC, "rope.jpg")
    save(normal_map(height, 2.4), SRC, "rope_n.png")


def fabric():
    s = 256
    y, x = np.mgrid[0:s, 0:s] / s
    knit = np.sin(x * 64 * np.pi) * np.sin(y * 64 * np.pi) * 0.5 + noise(s, s, 2) * 0.35
    folds = noise(s, s, 64, 32) * 2.2
    save(normal_map(knit * 0.6 + folds, 0.9), SRC, "fabric_n.png")
    col = 244 + knit * 9 + noise(s, s, 32) * 6
    save(rgb(np.dstack((col, col, col))), SRC, "fabric.jpg")


def outfield():
    """Manicured night-match outfield covering 135 x 135 world units."""
    s = 2048
    units = 135.0
    j, i = np.mgrid[0:s, 0:s]
    x = (i + 0.5) / s * units - units / 2
    z = (j + 0.5) / s * units - units / 2  # +z is down the image
    pz = z + 9  # rings centred on the middle of the pitch
    r = np.hypot(x, pz)
    soft = lambda v: np.clip(v * 9, -1, 1)
    ring = soft(np.sin(r / 4.6 * np.pi))
    stripe = soft(np.sin(x / 3.1 * np.pi))
    mow = ring * 0.8 + stripe * 0.35
    mow = np.where(r < 27, stripe * 0.75 + soft(np.sin(pz / 3.1 * np.pi)) * 0.55, mow)
    fine = noise(s, s, 2) * 0.55 + noise(s, s, 6) * 0.3 + noise(s, s, 1) * 0.35
    clump = noise(s, s, 24) * 0.6 + noise(s, s, 96) * 0.4
    col = np.zeros((s, s, 3))
    col[:] = (48, 112, 34)
    col += mow[..., None] * np.array([7, 15, 4])
    col += fine[..., None] * np.array([12, 20, 6])
    col += clump[..., None] * np.array([7, 8, 1])
    # worn earth round the bowlers' run-ups and either end of the square
    for cz, rad, amt in ((-24.5, 3.0, 0.55), (6.0, 2.6, 0.5), (-9, 6.0, 0.14)):
        wear = np.clip(1 - np.hypot(x * 1.5, z - cz) / rad, 0, 1) * (0.7 + noise(s, s, 8) * 0.5)
        col += (np.clip(wear, 0, 1) * amt)[..., None] * (np.array([150, 126, 72]) - col)
    # painted 30-yard circle dots
    ang = np.arctan2(x, pz)
    dots = (np.abs(r - 27) < 0.2) & (np.abs(((ang / (2 * np.pi) * 90) % 1) - 0.5) < 0.17)
    col[dots] = (226, 232, 214)
    save(rgb(col), OUT, "outfield.jpg", 88)
    s = 512
    blades = Image.new("L", (s, s), 90)
    d = ImageDraw.Draw(blades)
    for _ in range(9000):
        bx, by = rng.integers(0, s, 2)
        dx, dy = rng.normal(0, 3), -rng.uniform(5, 13)
        d.line([(bx, by), (bx + dx, by + dy)], fill=int(rng.uniform(110, 255)), width=2)
    height = np.asarray(blades.filter(ImageFilter.GaussianBlur(0.6)), float) / 255
    save(normal_map(height, 2.2), OUT, "turf_n.jpg", 92)


def pitch():
    """22-yard rolled clay strip, 3.35 x 23 world units; top of the image is the bowler's end."""
    w, h = 512, 3072
    j, i = np.mgrid[0:h, 0:w]
    x = (i + 0.5) / w * 3.35 - 1.675
    z = (j + 0.5) / h * 23 - 20.5
    grain = noise(h, w, 2) * 0.6 + noise(h, w, 6) * 0.4
    patch = noise(h, w, 96) * 0.6 + noise(h, w, 24) * 0.4
    roller = noise(h, w, 768, 9)
    col = np.zeros((h, w, 3))
    col[:] = (190, 152, 98)
    col += patch[..., None] * np.array([15, 12, 7]) + grain[..., None] * 9 + roller[..., None] * np.array([8, 8, 5])
    green = np.clip(noise(h, w, 48) - 0.15, 0, 1) * np.clip(1 - np.abs(z + 9) / 7, 0, 1)
    col += (green * 0.35)[..., None] * (np.array([120, 134, 62]) - col)
    height = grain * 0.35 + patch * 0.6
    # cracks
    img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(img)
    for _ in range(46):
        px, py = rng.uniform(40, w - 40), rng.uniform(300, h - 300)
        a = rng.uniform(0, 6.28)
        for _ in range(int(rng.uniform(5, 16))):
            a += rng.normal(0, 0.6)
            nx, ny = px + np.cos(a) * 11, py + np.sin(a) * 11
            d.line([(px, py), (nx, ny)], fill=int(rng.uniform(90, 180)), width=1)
            px, py = nx, ny
    crack = np.asarray(img.filter(ImageFilter.GaussianBlur(0.5)), float) / 255
    col *= (1 - crack * 0.38)[..., None]
    height -= crack * 1.4
    # footmarks, ball marks and worn batting guards
    marks = np.zeros((h, w))
    for cz, cx, n in ((-18.6, 0.45, 130), (0.3, -0.42, 110), (-17.9, -0.5, 50), (-0.4, 0.3, 60), (-6.0, 0.0, 70)):
        for _ in range(n):
            mx, mz = cx + rng.normal(0, 0.22), cz + rng.normal(0, 0.5 if n != 70 else 1.8)
            u, v = int((mx + 1.675) / 3.35 * w), int((mz + 20.5) / 23 * h)
            rx, ry = int(rng.uniform(3, 12)), int(rng.uniform(5, 20))
            if rx < u < w - rx and ry < v < h - ry:
                yy, xx = np.mgrid[-ry:ry, -rx:rx]
                blot = np.clip(1 - (xx / rx) ** 2 - (yy / ry) ** 2, 0, 1) * rng.uniform(0.25, 0.8)
                marks[v - ry:v + ry, u - rx:u + rx] = np.maximum(marks[v - ry:v + ry, u - rx:u + rx], blot)
    col += (marks * 0.62)[..., None] * (np.array([126, 92, 56]) - col)
    height -= marks * 1.1
    # creases, painted on the clay
    paint = np.zeros((h, w), bool)
    for cz, back in ((1.0, 1), (-19.0, -1)):
        paint |= (np.abs(z - cz) < 0.03) & (np.abs(x) < 1.38)
        paint |= np.abs(z - (cz - 1.22 * back)) < 0.034
        paint |= (np.abs(np.abs(x) - 1.31) < 0.026) & (np.abs(z - cz - 0.1 * back) < 1.33)
    a = np.where(paint, np.clip(0.93 + grain * 0.2, 0, 1), 0)
    col += a[..., None] * (np.array([246, 244, 234]) - col)
    # feather the sides into the outfield
    alpha = np.clip((1.675 - np.abs(x) + noise(h, w, 24) * 0.012) / 0.08, 0, 1)
    out = np.dstack((np.clip(col, 0, 255), alpha * 255)).astype(np.uint8)
    save(Image.fromarray(out, "RGBA"), OUT, "pitch.png")
    save(normal_map(height, 1.3), OUT, "pitch_n.jpg", 90)


def boards():
    w, h = 4096, 128
    img = Image.new("RGB", (w, h), (4, 8, 22))
    d = ImageDraw.Draw(img)
    panels = (
        ("GAME ARENA", (18, 64, 168), (255, 255, 255)),
        ("CRICKET SMASH", (168, 14, 44), (255, 232, 150)),
        ("HIT  IT  BIG!", (246, 172, 24), (16, 18, 40)),
        ("SIX  •  SIX  •  SIX", (6, 116, 108), (220, 255, 246)),
    )
    pw = w // len(panels)
    for k, (label, bg, fg) in enumerate(panels):
        x0 = k * pw
        grad = np.linspace(1.22, 0.72, h)[:, None, None] * np.array(bg)[None, None, :]
        img.paste(rgb(np.repeat(grad, pw - 8, 1)), (x0 + 4, 0))
        for s in range(3):
            sx = x0 + 34 + s * 26
            d.polygon([(sx, 24), (sx + 14, 24), (sx + 46, 64), (sx + 14, 104), (sx, 104), (sx + 32, 64)], fill=fg)
        size = 70
        while d.textlength(label, font=font(size, True)) > pw - 250:
            size -= 2
        d.text((x0 + pw / 2 + 50, 66), label, font=font(size, True), fill=fg, anchor="mm")
    # LED pixel grid
    a = np.asarray(img, float)
    a[::4, :, :] *= 0.62
    a[:, ::4, :] *= 0.72
    save(rgb(a), OUT, "boards.jpg", 90)


def screen():
    w, h = 1024, 512
    y = np.linspace(0, 1, h)[:, None]
    a = np.zeros((h, w, 3))
    a[:] = np.array([8, 14, 48])
    a += (1 - y)[..., None] * np.array([24, 30, 80])
    img = rgb(a)
    d = ImageDraw.Draw(img)
    d.rectangle([14, 14, w - 15, h - 15], outline=(70, 220, 255), width=8)
    d.text((w / 2, 112), "GAME ARENA", font=font(58, True), fill=(120, 230, 255), anchor="mm")
    d.text((w / 2, 252), "CRICKET", font=font(128, True), fill=(255, 255, 255), anchor="mm")
    d.text((w / 2, 392), "SMASH!", font=font(128, True), fill=(255, 196, 48), anchor="mm")
    p = np.asarray(img, float)
    p[::5, :, :] *= 0.6
    p[:, ::5, :] *= 0.75
    save(rgb(p), OUT, "screen.jpg", 90)


for make in (willow, stickers, grip, ball, stump_band, rope, fabric, outfield, pitch, boards, screen):
    make()
