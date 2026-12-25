#!/usr/bin/env python3
"""Rebuilds the Medium-quality copies of the lobby artwork and the large game textures.

Run from the repository root after changing the originals (needs Pillow):
    python3 tools/build-medium-art.py
"""
from pathlib import Path

from PIL import Image

ASSETS = Path(__file__).resolve().parent.parent / "client" / "assets"

# (source, width in pixels, encoder quality)
JOBS = [
    *[(f"arena/{name}.webp", 512, 74) for name in (
        "fast-hoops", "bullseye", "galaxy-blitz", "turbo-rush",
        "penalty-kings", "strike-zone", "cricket-smash", "hyper-puck")],
    ("winter/night-backdrop.webp", 1280, 62),
    ("winter/title.webp", 960, 82),
    ("winter/snow-beam.webp", 1600, 70),
    ("cricket/outfield.jpg", 1024, 80),
    ("cricket/pitch.png", 384, 86),
    ("cricket/pitch_n.jpg", 256, 80),
    ("cricket/turf_n.jpg", 256, 80),
    ("cricket/boards.jpg", 2048, 82),
    ("cricket/screen.jpg", 768, 82),
    ("galaxy/space.jpg", 1600, 78),
]

for source, width, quality in JOBS:
    path = ASSETS / source
    target = path.parent / "medium" / path.name
    if path.suffix == ".png":
        target = target.with_suffix(".webp")
    target.parent.mkdir(exist_ok=True)
    image = Image.open(path)
    if image.width > width:
        image = image.resize((width, round(image.height * width / image.width)), Image.LANCZOS)
    if target.suffix == ".webp":
        image.save(target, quality=quality, method=6)
    else:
        image.convert("RGB").save(target, quality=quality, optimize=True, progressive=True)
    print(f"{source}: {path.stat().st_size // 1024}K -> {target.stat().st_size // 1024}K")
