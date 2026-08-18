#!/usr/bin/env python3
"""Prepare the source logo for icon generation.

This is an AUTHORING step, not part of `npm run build`. It runs when the logo
artwork changes and commits its output. The Node build stays dependency-free and
reads only the PNG this produces.

    python build/prepare-logo.py

What it does, and why:

The supplied artwork is a JPEG, which has no alpha channel — its background is
solid white. An extension icon needs transparency, or it renders as a white tile
in the toolbar and looks broken against a dark theme.

Keying out every white pixel would be wrong: each form in this mark has a white
circle inside it. A global key punches holes straight through the artwork. So the
background is found by flood-filling inward from the border, which reaches only
white that is connected to the edge. Interior white stays opaque.

JPEG also introduces ringing around hard edges, so the fill runs with a
tolerance rather than matching pure white exactly.
"""

from pathlib import Path
import sys

from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "cienfuegoslogo.jpg"
OUT_DIR = ROOT / "assets"
OUT = OUT_DIR / "logo.png"

# A colour that cannot occur in the artwork, used to mark background pixels.
SENTINEL = (255, 0, 255)

# How far from pure white still counts as background. Generous enough to swallow
# JPEG ringing, tight enough not to eat the pale yellow form.
TOLERANCE = 40


def main() -> int:
    if not SOURCE.exists():
        print(f"error: {SOURCE} not found", file=sys.stderr)
        return 1

    image = Image.open(SOURCE).convert("RGB")
    width, height = image.size

    # Flood inward from every border pixel. Seeding only the four corners would
    # miss a background region that touches an edge without reaching a corner.
    seeds = (
        [(x, 0) for x in range(0, width, 8)]
        + [(x, height - 1) for x in range(0, width, 8)]
        + [(0, y) for y in range(0, height, 8)]
        + [(width - 1, y) for y in range(0, height, 8)]
    )

    for seed in seeds:
        if image.getpixel(seed) == SENTINEL:
            continue  # already flooded
        r, g, b = image.getpixel(seed)
        if r < 255 - TOLERANCE or g < 255 - TOLERANCE or b < 255 - TOLERANCE:
            continue  # this edge pixel is artwork, not background
        ImageDraw.floodfill(image, seed, SENTINEL, thresh=TOLERANCE)

    # Build the alpha channel from the sentinel using band operations. A
    # per-pixel Python loop over 16 million pixels takes minutes; this runs in C.
    r, g, b = image.split()
    is_sentinel = ImageChops.multiply(
        ImageChops.multiply(
            r.point(lambda v: 255 if v == SENTINEL[0] else 0),
            g.point(lambda v: 255 if v == SENTINEL[1] else 0),
        ),
        b.point(lambda v: 255 if v == SENTINEL[2] else 0),
    )

    # Restore the original colours so no magenta survives, and use the sentinel
    # mask only as alpha.
    out = Image.open(SOURCE).convert("RGBA")
    out.putalpha(ImageChops.invert(is_sentinel))

    cleared = sum(is_sentinel.histogram()[255:])

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # optimize=True drops Pillow's default ancillary chunks; the Node encoder
    # rewrites the shipped icons from scratch anyway, emitting only IHDR/IDAT/IEND.
    out.save(OUT, "PNG", optimize=True)

    total = width * height
    print(f"read   {SOURCE.name}  {width}x{height} JPEG (no alpha)")
    print(f"keyed  {cleared / total * 100:.1f}% of pixels to transparent")
    print(f"wrote  {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
