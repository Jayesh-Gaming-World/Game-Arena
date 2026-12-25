"""Paint the Galaxy Blitz deep space backdrop: nebula, star fields, a ringed gas giant and a moon.

Run on its own with: python3 tools/blender/galaxy_backdrop.py out.jpg
"""
import sys

import numpy as np
from PIL import Image

import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

W, H = 2560, 1600
LIGHT = np.array([-0.62, 0.55, 0.56], np.float32)
LIGHT /= np.linalg.norm(LIGHT)


def _hash(ix, iy, iz, seed):
    h = (ix.astype(np.uint32) * np.uint32(374761393) + iy.astype(np.uint32) * np.uint32(668265263)
         + iz.astype(np.uint32) * np.uint32(2147483647) + np.uint32((seed * 1274126177) & 0xFFFFFFFF))
    h = (h ^ (h >> np.uint32(13))) * np.uint32(1103515245)
    h ^= h >> np.uint32(16)
    return (h & np.uint32(0xFFFFFF)).astype(np.float32) / np.float32(0xFFFFFF)


def noise(x, y, z=None, seed=0):
    z = np.zeros_like(x) if z is None else z
    xi, yi, zi = (np.floor(a).astype(np.int64) for a in (x, y, z))
    fx, fy, fz = (x - xi).astype(np.float32), (y - yi).astype(np.float32), (z - zi).astype(np.float32)
    fx, fy, fz = (f * f * f * (f * (f * 6 - 15) + 10) for f in (fx, fy, fz))
    out = 0
    for dz in (0, 1):
        wz = fz if dz else 1 - fz
        a = _hash(xi, yi, zi + dz, seed)
        b = _hash(xi + 1, yi, zi + dz, seed)
        c = _hash(xi, yi + 1, zi + dz, seed)
        d = _hash(xi + 1, yi + 1, zi + dz, seed)
        out = out + wz * ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy)
    return out


def fbm(x, y, z=None, octaves=5, seed=0, gain=0.55):
    total, amp, norm = 0, 1.0, 0.0
    for o in range(octaves):
        s = 2.07 ** o
        total = total + amp * noise(x * s + o * 3.7, y * s + o * 1.9, None if z is None else z * s, seed + o * 13)
        norm += amp
        amp *= gain
    return total / norm


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def rgb(r, g, b):
    return np.array([r, g, b], np.float32) / 255.0


def over(img, color, alpha):
    return img + (color - img) * alpha[..., None]


def screen(img, color, alpha):
    return 1 - (1 - img) * (1 - color * alpha[..., None])


def nebula(img, u, v):
    wx = fbm(u * 2.2, v * 2.2, octaves=5, seed=1) - 0.5
    wy = fbm(u * 2.2, v * 2.2, octaves=5, seed=2) - 0.5
    a, b = u + wx * 0.42, v + wy * 0.42
    wx2 = fbm(a * 4.5, b * 4.5, octaves=4, seed=3) - 0.5
    wy2 = fbm(a * 4.5 + 5, b * 4.5, octaves=4, seed=13) - 0.5
    a, b = a + wx2 * 0.1, b + wy2 * 0.1
    billow = 0.45 + 1.1 * smooth(0.25, 0.8, fbm(a * 9, b * 9, octaves=6, seed=14, gain=0.68))
    # A diagonal galactic band from lower left up to the right.
    band = np.exp(-(((v - 0.52) + (u - 0.8) * 0.32 + (fbm(u * 1.7, v * 1.7, octaves=3, seed=4) - 0.5) * 0.5) / 0.3) ** 2)
    violet = smooth(0.42, 0.78, fbm(a * 2.4, b * 2.4, octaves=7, seed=5, gain=0.6))
    teal = smooth(0.48, 0.8, fbm(a * 3.0 + 9, b * 3.0, octaves=7, seed=6, gain=0.6))
    rose = smooth(0.55, 0.84, fbm(a * 3.8, b * 3.8 + 4, octaves=6, seed=7, gain=0.6))
    img = screen(img, rgb(92, 38, 150), np.clip(violet * (0.18 + 0.56 * band) * billow, 0, 1))
    img = screen(img, rgb(16, 112, 140), np.clip(teal * (0.2 + 0.62 * band) * billow * smooth(1.35, 0.25, np.abs(u - 0.95)), 0, 1))
    img = screen(img, rgb(178, 54, 112), np.clip(rose * band * 0.42 * billow, 0, 1))
    # Glowing filaments where gas folds over itself.
    ridge = 1 - np.abs(fbm(a * 5.5, b * 5.5, octaves=6, seed=8, gain=0.62) * 2 - 1)
    filament = smooth(0.86, 0.995, ridge) * band * smooth(0.4, 0.7, violet + teal)
    img = screen(img, rgb(150, 160, 255), filament * 0.3)
    # Dark dust lanes cut across the glow.
    dust = smooth(0.5, 0.72, fbm(a * 4.2 + 3, b * 5.6, octaves=7, seed=9, gain=0.62))
    img = over(img, rgb(6, 5, 14), dust * band * 0.66)
    core = np.exp(-(((u - 1.02) / 0.2) ** 2 + ((v - 0.36) / 0.13) ** 2))
    img = screen(img, rgb(255, 184, 150), core * smooth(0.35, 0.75, fbm(a * 7, b * 7, octaves=5, seed=10)) * 0.3 * (1 - dust * 0.8))
    return img, band


def stars(img, band):
    rng = np.random.default_rng(7)
    flat = img.reshape(-1, 3)
    # Unresolved star dust, denser inside the galactic band.
    n = 90000
    x, y = rng.integers(0, W, n), rng.integers(0, H, n)
    keep = rng.random(n) < 0.18 + 0.82 * band[y, x]
    x, y = x[keep], y[keep]
    level = (rng.random(len(x)) ** 4) * 0.62 + 0.08
    temps = np.array([rgb(170, 196, 255), rgb(235, 240, 255), rgb(255, 244, 222), rgb(255, 208, 160)])
    color = temps[rng.integers(0, 4, len(x))]
    np.add.at(flat, y * W + x, color * level[:, None])
    img = np.clip(flat, 0, 1).reshape(H, W, 3)
    # Brighter stars with soft halos; a handful with diffraction spikes.
    for i in range(520):
        cx, cy = rng.uniform(0, W), rng.uniform(0, H)
        mag = rng.random() ** 3
        core = 0.7 + mag * 1.7
        reach = int(6 + mag * 26) if i > 14 else 70
        x0, x1 = max(0, int(cx) - reach), min(W, int(cx) + reach + 1)
        y0, y1 = max(0, int(cy) - reach), min(H, int(cy) + reach + 1)
        if x1 <= x0 or y1 <= y0:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1) - cx, np.arange(y0, y1) - cy)
        r2 = gx * gx + gy * gy
        glow = np.exp(-r2 / (core * core)) + np.exp(-r2 / (core * 4.5) ** 2) * 0.16 * (0.3 + mag)
        if i <= 14:
            spike = np.exp(-np.abs(gy) / 0.9) * np.exp(-np.abs(gx) / 20) + np.exp(-np.abs(gx) / 0.9) * np.exp(-np.abs(gy) / 20)
            glow += spike * 0.5 * smooth(reach, reach * 0.3, np.sqrt(r2))
        color = temps[rng.integers(0, 4)]
        patch = img[y0:y1, x0:x1]
        img[y0:y1, x0:x1] = 1 - (1 - patch) * (1 - np.clip(color * (glow * (0.35 + 0.65 * mag))[..., None], 0, 1))
    return img


def planet(img, px, py):
    cx, cy, radius = W * 0.055, H * 0.985, H * 0.43
    x, y = (px - cx) / radius, (cy - py) / radius
    r = np.hypot(x, y)
    # Ring plane, tipped towards the viewer and rolled.
    tilt, roll = np.radians(19), np.radians(-19)
    normal = np.array([np.sin(roll) * np.cos(tilt), np.cos(roll) * np.cos(tilt), np.sin(tilt)], np.float32)
    ring_z = -(normal[0] * x + normal[1] * y) / normal[2]
    ring_r = np.sqrt(x * x + y * y + ring_z * ring_z)

    def density(rr):
        fine = fbm(rr * 42, rr * 0 + 3.3, octaves=4, seed=21)
        wide = fbm(rr * 9, rr * 0 + 1.1, octaves=3, seed=22)
        d = smooth(0.24, 0.75, fine) * 0.75 + smooth(0.35, 0.7, wide) * 0.45
        d *= smooth(1.24, 1.3, rr) * smooth(2.12, 2.03, rr)
        d *= 1 - 0.92 * np.exp(-((rr - 1.72) / 0.022) ** 2)
        d *= 1 - 0.7 * np.exp(-((rr - 1.95) / 0.01) ** 2)
        d *= 0.55 + 0.45 * smooth(1.3, 1.55, rr)
        return np.clip(d, 0, 1)

    # Atmospheric halo behind everything.
    lit_side = np.clip((x * LIGHT[0] + y * LIGHT[1]) / np.maximum(r, 1e-4) * 0.75 + 0.45, 0, 1)
    halo = np.exp(-np.maximum(r - 1, 0) / 0.035) * (r >= 1) * lit_side
    wide_halo = np.exp(-np.maximum(r - 1, 0) / 0.16) * (r >= 1) * lit_side
    img = screen(img, rgb(90, 175, 255), np.clip(halo * 0.85 + wide_halo * 0.22, 0, 1))

    inside = r < 1
    z = np.sqrt(np.clip(1 - x * x - y * y, 0, 1))
    n = np.stack([x, y, z], -1)
    lat = n @ normal
    e1 = np.cross(normal, np.array([0, 0, 1], np.float32))
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(normal, e1)
    a, b = n @ e1, n @ e2
    turb = fbm(a * 4.0, lat * 11.0, b * 4.0, octaves=6, seed=23) - 0.5
    swirl = fbm(a * 9.0 + turb * 3, lat * 24.0 + turb * 4, b * 9.0, octaves=5, seed=24) - 0.5
    warped = lat + turb * 0.065 + swirl * 0.028
    bands = fbm(warped * 8.5, warped * 0 + 0.5, octaves=5, seed=25, gain=0.65)
    stops = [0.24, 0.38, 0.47, 0.55, 0.64, 0.78]
    colors = [rgb(17, 32, 78), rgb(38, 82, 150), rgb(98, 152, 200), rgb(192, 214, 226), rgb(64, 118, 178), rgb(140, 116, 160)]
    surface = np.stack([np.interp(bands, stops, [c[k] for c in colors]) for k in range(3)], -1).astype(np.float32)
    surface *= (0.86 + 0.28 * fbm(a * 26, lat * 80 + turb * 9, b * 26, octaves=3, seed=26))[..., None]
    # A great storm with a spiral core.
    storm_at = np.array([0.45, 0.42, 0.79], np.float32)
    storm_at /= np.linalg.norm(storm_at)
    du, dv = (n - storm_at) @ e1, (n - storm_at) @ normal
    sr = np.hypot(du / 0.17, dv / 0.085)
    ang = np.arctan2(dv / 0.085, du / 0.17)
    spiral = fbm(np.cos(ang + sr * 4) * 2.4, np.sin(ang + sr * 4) * 2.4, sr * 5, octaves=4, seed=27)
    storm = smooth(1.15, 0.55, sr + turb * 0.7)
    surface = over(surface, rgb(226, 214, 204), storm * smooth(0.35, 0.7, spiral) * 0.8)
    surface = over(surface, rgb(120, 70, 96), smooth(0.45, 0.1, sr) * 0.55)

    ndl = n @ LIGHT
    diffuse = smooth(-0.12, 0.85, ndl) ** 1.15
    # Ring shadow falling across the cloud tops.
    t = -(n @ normal) / float(LIGHT @ normal)
    hit = n + LIGHT * t[..., None]
    shadow = np.where(t > 0, density(np.linalg.norm(hit, axis=-1)), 0)
    diffuse = diffuse * (1 - shadow * 0.72)
    limb = 0.45 + 0.55 * z ** 0.45
    lit = surface * (diffuse * limb * 1.16)[..., None] + rgb(10, 14, 36) * (1 - diffuse)[..., None] * 0.5
    fresnel = (1 - z) ** 2.6
    lit = screen(np.clip(lit, 0, 1), rgb(120, 200, 255), np.clip(fresnel * smooth(-0.25, 0.6, ndl) * 1.05, 0, 1))
    edge = smooth(1.0, 1.0 - 2.2 / radius, r)
    img = over(img, np.clip(lit, 0, 1), edge * inside)

    # Rings in front of the planet or beside it.
    d = density(ring_r)
    front = (~inside) | (ring_z > z)
    point = np.stack([x, y, ring_z], -1)
    along = point @ LIGHT
    miss = np.linalg.norm(point - LIGHT * along[..., None], axis=-1)
    in_shadow = smooth(1.05, 0.97, miss) * (along < 0)
    tone = fbm(ring_r * 17, ring_r * 0 + 7, octaves=3, seed=28)
    ring_color = np.stack([np.interp(tone, [0.3, 0.5, 0.7], [c[k] for c in (rgb(112, 92, 108), rgb(184, 170, 166), rgb(150, 164, 196))]) for k in range(3)], -1).astype(np.float32)
    ring_color = ring_color * (1 - 0.86 * in_shadow)[..., None]
    return over(img, ring_color * 0.82, d * 0.66 * front)


def moon(img, px, py):
    cx, cy, radius = W * 0.835, H * 0.2, H * 0.062
    x, y = (px - cx) / radius, (cy - py) / radius
    r = np.hypot(x, y)
    z = np.sqrt(np.clip(1 - r * r, 0, 1))
    tone = fbm(x * 2.5, y * 2.5, z * 2.5, octaves=6, seed=31)
    height = tone * 0.5
    rng = np.random.default_rng(12)
    for count, low, high in ((8, 0.18, 0.34), (40, 0.07, 0.15), (120, 0.025, 0.06)):
        for _ in range(count):
            c = rng.normal(size=3)
            c /= np.linalg.norm(c)
            c[2] = abs(c[2])
            size = rng.uniform(low, high)
            d = np.sqrt((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2) / size
            height += size * (-0.5 * np.clip(1 - d * d, 0, 1) + 0.22 * np.exp(-((d - 1.05) / 0.2) ** 2))
    gy, gx = np.gradient(height)
    nx, ny, nz = x - gx * radius * 0.55, y + gy * radius * 0.55, z
    norm = np.maximum(np.sqrt(nx * nx + ny * ny + nz * nz), 1e-4)
    ndl = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / norm
    albedo = 0.35 + 0.5 * tone
    color = rgb(176, 160, 170) * (albedo * np.clip(ndl, 0, 1) * 1.25)[..., None] + rgb(14, 14, 30)
    glow = np.exp(-np.maximum(r - 1, 0) / 0.18) * (r >= 1) * np.clip((x * LIGHT[0] + y * LIGHT[1]) / np.maximum(r, 1e-4), 0, 1)
    img = screen(img, rgb(150, 140, 200), glow * 0.28)
    return over(img, np.clip(color, 0, 1), smooth(1.0, 1.0 - 2.0 / radius, r))


def paint_backdrop(path):
    py, px = np.mgrid[0:H, 0:W].astype(np.float32)
    u, v = px / H, py / H
    img = rgb(5, 7, 20) + (rgb(9, 8, 28) - rgb(5, 7, 20)) * v[..., None]
    img, band = nebula(img, u, v)
    img = stars(img.astype(np.float32), band)
    # Warm spill from the system's sun just beyond the upper left corner.
    sun = np.exp(-np.hypot((u - (-0.05)) / 0.5, (v + 0.06) / 0.34))
    img = screen(img, rgb(255, 190, 130), sun * 0.34)
    img = moon(img, px, py)
    img = planet(img, px, py)
    q = np.hypot((px / W - 0.5) * 1.35, py / H - 0.5)
    img = img * (1 - 0.3 * smooth(0.45, 0.95, q))[..., None]
    # Fine grain stops the smooth gradients from banding.
    grain = np.random.default_rng(3).random((H, W, 1)) - 0.5
    img = np.clip(img + grain / 180, 0, 1)
    Image.fromarray((img * 255 + 0.5).astype(np.uint8)).save(path, quality=88, subsampling=0, optimize=True, progressive=True)
    print("PAINTED", path, os.path.getsize(path) // 1024, "KB")


if __name__ == "__main__":
    paint_backdrop(sys.argv[1] if len(sys.argv) > 1 else "space.jpg")
