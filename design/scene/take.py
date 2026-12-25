# SPDX-License-Identifier: 0BSD
"""take.py PARTS2: the photographs of the desktop (desktop/feature/look/test/origin.sh) as lossless WebP into photos/.

It keeps the places of parts.json and says what differs from them, so that a
photograph with another geometry cannot come in unseen."""
import json
import sys
from pathlib import Path

from PIL import Image

source, photos = Path(sys.argv[1]), Path(__file__).parent/"photos"
names = {"wallpaper": "wall"}
places = {p["id"]: p for p in json.loads((photos/"parts.json").read_text(encoding="utf-8"))["debian-desktop"]}
for theme in ("light", "dark"):
    for scale in (1, 2):
        for part in ("wallpaper", "icons", "dock", "clock", "files", "terminal", "writer", "editor", "firefox"):
            name = names.get(part, part)
            place = places[name]
            size = round(place["w"]*scale), round(place["h"]*scale)
            # At 1x the shell puts these two on whole points, one beside those of 2x. One place for both: the sharper picture, made smaller.
            small = scale == 1 and part in ("icons", "clock")
            im = Image.open(source/f"debian-{theme}-{2 if small else scale}x-{part}.png").convert("RGBA")
            if small:
                im = im.resize((im.width//2 + im.width % 2, im.height//2), Image.Resampling.LANCZOS)
            if max(abs(a-b) for a, b in zip(im.size, size)) > 2*scale:
                print(f"debian {theme} {scale}x {name}: {im.size}, the scene has a place of {size}")
            alpha = im.getchannel("A").getextrema()[0] < 255
            (im if alpha else im.convert("RGB")).save(photos/f"debian-{theme}-{scale}x-{name}.webp", lossless=True, quality=100, method=6, exact=True)
if (source/"debian-simple-1x.png").exists():
    one = Image.open(source/"debian-simple-1x.png").convert("RGB")
    for scale in (1, 2):
        im = one.resize((one.width*scale, one.height*scale), Image.Resampling.LANCZOS)
        for theme in ("light", "dark"):
            im.save(photos/f"debian-simple-{theme}-{scale}x-wall.webp", lossless=True, quality=100, method=6, exact=True)
for part in ("files", "terminal", "writer", "editor", "firefox"):
    if not (source/f"{part}.shapes.json").exists():
        # Firefox of the layer has its accessibility switched off. Its window has the same form as when the list was made.
        print(f"{part}: no new list of shapes, the one that is here stays")
        continue
    shapes = json.loads((source/f"{part}.shapes.json").read_text(encoding="utf-8"))
    (photos/f"{part}.shapes.json").write_text(json.dumps(shapes, ensure_ascii=False, separators=(",", ":"))+"\n", encoding="utf-8", newline="\n")
if (source/"made.json").exists():
    (photos/"made.json").write_text((source/"made.json").read_text(encoding="utf-8"), encoding="utf-8", newline="\n")
