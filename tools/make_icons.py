#!/usr/bin/env python3
"""Generate dartboard app icons as PNGs (pure stdlib, no dependencies).

Draws a stylised dartboard: 20 alternating segments, double/treble rings,
bull and outer bull, on the app's dark background. Run:

    python -I tools/make_icons.py
"""
import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "icons")

BG = (15, 17, 21)          # app background
BLACK = (26, 26, 26)
CREAM = (232, 217, 160)
RED = (204, 30, 46)
GREEN = (46, 139, 87)
WIRE = (60, 65, 75)


def pixel_color(x, y, size):
    cx = cy = size / 2
    dx, dy = x - cx, y - cy
    r = math.hypot(dx, dy) / (size / 2)  # 0 at centre, 1 at edge

    if r > 0.98:
        return BG
    if r > 0.95:
        return WIRE  # outer rim

    # Segment index (0..19) from angle; offset so a wedge is centred up top.
    ang = (math.atan2(dy, dx) + math.pi) / (2 * math.pi)  # 0..1
    seg = int(ang * 20) % 20
    odd = seg % 2 == 1

    if r <= 0.055:
        return RED       # inner bull
    if r <= 0.11:
        return GREEN     # outer bull
    if r <= 0.58:
        return BLACK if odd else CREAM        # inner single
    if r <= 0.64:
        return RED if odd else GREEN          # treble ring
    if r <= 0.88:
        return BLACK if odd else CREAM        # outer single
    if r <= 0.95:
        return RED if odd else GREEN          # double ring
    return BG


def write_png(path, size):
    raw = bytearray()
    for y in range(size):
        raw.append(0)  # filter type 0 for each scanline
        for x in range(size):
            raw.extend(pixel_color(x, y, size))
    comp = zlib.compress(bytes(raw), 9)

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)  # 8-bit RGB
    with open(path, "wb") as f:
        f.write(sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", comp) + chunk(b"IEND", b""))
    print("wrote", path)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in (180, 192, 512):
        write_png(os.path.join(OUT_DIR, f"icon-{size}.png"), size)


if __name__ == "__main__":
    main()
