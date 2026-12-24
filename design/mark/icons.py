# SPDX-License-Identifier: 0BSD
"""icons.py OUT: icon-192.png and icon-512.png, the dark form of icon-maskable.svg.

The mark has only rectangles with whole numbers in both sizes, so nothing is
drawn by a renderer, and each machine makes the same pixels."""
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw

here = Path(__file__).parent
svg = (here/"icon-maskable.svg").read_text(encoding="utf-8")
dark = re.search(r"prefers-color-scheme: dark\)\s*\{\s*g \{([^}]*)\}", svg)[1]
colour = dict(re.findall(r"--(\w+): (#[0-9a-f]{6})", dark))
for size in (192, 512):
    im = Image.new("RGBA", (size, size), colour["ground"])
    draw = ImageDraw.Draw(im)
    for name, path in re.findall(r'<path fill="var\(--(\w+)\)" d="([^"]+)"', svg):
        for x, y, w, h in re.findall(r"M(\d+) (\d+)h(\d+)v(\d+)[Hh]-?\d+z", path):
            # In 512: 64 around it, 16 for one unit.
            a, b, c, d = (n*size//512 for n in (64+16*int(x), 64+16*int(y), 64+16*(int(x)+int(w)), 64+16*(int(y)+int(h))))
            draw.rectangle((a, b, c-1, d-1), fill=colour[name])
    im.save(Path(sys.argv[1])/f"icon-{size}.png", optimize=True)
