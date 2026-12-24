#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""wall.py PICTURE OUT.bwa [dark|light [WIDTHxHEIGHT]] : a wallpaper for the shell.

One byte for each pixel and 256 colours, in three sizes, so that nothing is
made smaller or unpacked while the desktop runs. `dark`: its left side is
dark, so the names of the icons are light. Without the word we look."""
import struct, sys
from PIL import Image

SIZES = (1366, 768), (1600, 900), (1920, 1080)


def cut(im, w, h):
    """As much as fits; from the middle of the height and the right side."""
    s = max(w / im.width, h / im.height)
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    y = (im.height - h) // 2
    return im.crop((im.width - w, y, im.width, y + h))


def main(src, out, tone=None, only=None):
    global SIZES
    if only:  # the three places of the file hold the same size
        SIZES = (tuple(map(int, only.split("x"))),) * 3
    im = Image.open(src).convert("RGB")
    big = cut(im, *SIZES[-1])
    table = big.quantize(256, Image.MEDIANCUT, kmeans=2, dither=Image.NONE)
    left = big.crop((0, 0, 260, 600)).convert("L").resize((1, 1), Image.BOX).getpixel((0, 0))
    dark = tone == "dark" if tone else left < 128
    pal = table.getpalette()[:768] + [0] * 768
    head, body = struct.pack("<4sI", b"BWA2", dark), b""
    at = 8 + 12 * len(SIZES) + 1024
    for w, h in SIZES:
        head += struct.pack("<III", w, h, at + len(body))
        body += cut(im, w, h).quantize(palette=table, dither=Image.FLOYDSTEINBERG).tobytes()
    head += b"".join(struct.pack("<I", 0xff << 24 | pal[i] << 16 | pal[i + 1] << 8 | pal[i + 2]) for i in range(0, 768, 3))
    open(out, "wb").write(head + body)


main(*sys.argv[1:])
