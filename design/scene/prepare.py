# SPDX-License-Identifier: 0BSD
"""Build the checked-in scene assets with python prepare.py IN OUT."""
import base64
import io
import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image, ImageCms, ImageFilter

from launchers import SMALLER, smaller
from porcelain import render, terminal


CORE = ("wall", "icons", "dock", "clock", "files", "terminal", *SMALLER)
# The first paint is a desktop on which nothing is installed yet.
POSTER = ("wall", "icons-plain", "dock-plain", "clock", "files", "terminal")
PAD = 46
# One plate for the whole screen: a terminal, or the simple look.
FLAT = "terminal", "simple"
LICENCE = "/* SPDX-License-Identifier: 0BSD */"
FILTER = Image.Resampling.LANCZOS


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def encode(im, lossless=False, quality=85, **more):
    buf = io.BytesIO()
    im.save(buf, "WEBP", lossless=lossless, quality=quality, method=4, exact=True, **more)
    return buf.getvalue()


def uri(data):
    return 'url("data:image/webp;base64,'+base64.b64encode(data).decode("ascii")+'")'


def source(root, key, theme, scale, part):
    system = key.rsplit("-", 1)[0]
    for density in (scale, 3-scale):
        for prefix in (key, system):
            file = root / f"{prefix}-{theme}-{density}x-{part}.webp"
            if file.is_file():
                with Image.open(file) as src:
                    im = src.convert("RGBA")
                    if profile := src.info.get("icc_profile"):
                        im = ImageCms.profileToProfile(im, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                                                       ImageCms.createProfile("sRGB"), outputMode="RGBA")
                    return im
    raise FileNotFoundError(f"{key} {theme} {part} in {root}")


def pack(parts):
    width = max(800, max(p["w"]+4 for p in parts))
    positions, rows = {}, []
    height = 0
    for p in sorted(parts, key=lambda p: (-p["h"], -p["w"], p["id"])):
        w, h = p["w"]+4, p["h"]+4
        row = next((r for r in rows if r[0]+w <= width and h <= r[2]), None)
        if row is None:
            row = [0, height, h]
            rows.append(row)
            height += h
        positions[p["id"]] = row[0]+2, row[1]+2
        row[0] += w
    return positions, (width, height)


def crop_rules(key, parts, positions, size):
    result = []
    for p in parts:
        x, y = positions[p["id"]]
        w, h = p["w"], p["h"]
        aw, ah = size
        result.append(f'.rr-stack[data-set="{key}"] [data-id="{p["id"]}"]'
                      f'{{--rr-size:{100*aw/w:.7f}% {100*ah/h:.7f}%;'
                      f'--rr-pos:{100*x/(aw-w):.7f}% {100*y/(ah-h):.7f}%}}')
    return "\n".join(result)


def penumbra(w, h, height, radius=3):
    yy, xx = np.ogrid[-PAD:h+PAD, -PAD:w+PAD]
    def distance(x, y):
        dx = abs(x+.5-w/2)-w/2+radius
        dy = abs(y+.5-h/2)-h/2+radius
        return np.hypot(np.maximum(dx, 0), np.maximum(dy, 0))+np.minimum(np.maximum(dx, dy), 0)-radius

    blocked = np.zeros((h+2*PAD, w+2*PAD), np.float32)
    for i in range(36):
        angle = i*2.39996323
        r = math.sqrt((i+.5)/36)
        dx = height*(.54+.90*r*math.cos(angle))
        dy = height*(.46+.84*r*math.sin(angle))
        blocked += np.clip(.5-distance(xx-dx, yy-dy), 0, 1)/36
    contact = np.exp(-np.maximum(distance(xx, yy), 0)/(height*.25+1))*.145*min(1, 12/height)
    alpha = Image.fromarray((np.clip(.315*blocked+contact, 0, .54)*255).astype(np.uint8))
    im = Image.new("RGBA", alpha.size, (47, 42, 34))
    im.putalpha(alpha.filter(ImageFilter.GaussianBlur(1.2)))
    return im


def shadow_css():
    near = uri(encode(penumbra(124, 124, 12), True))
    far = uri(encode(penumbra(124, 124, 27), True))
    return f":root{{--rr-near:{near};--rr-far:{far}}}"


def bake(job):
    root, out, key, theme, parts = job
    system, mode = key.rsplit("-", 1)
    folder = out / key / theme
    folder.mkdir(parents=True, exist_ok=True)
    # The wallpaper is a file of its own: soft dunes need no lossless picture, which would be three quarters of all bytes.
    core = [p for p in parts if mode in FLAT or p["id"] in CORE and p["id"] != "wall"]
    positions, size = pack(core)
    clay = Image.new("RGBA", tuple(2*n for n in size))
    dry, large = {}, {}
    inventory = []
    photographs = {}
    for scale in (1, 2):
        atlas = Image.new("RGBA", tuple(n*scale for n in size))
        for part in parts:
            name = part["id"]
            wh = (part["w"]*scale, part["h"]*scale)
            im = (smaller(name, {n: i for (k, n), i in photographs.items() if k == scale}) if name in SMALLER
                  else source(root, key, theme, scale, name))
            if im.size != wh:
                im = im.resize(wh, FILTER)
            if name in positions:
                atlas.paste(im, tuple(n*scale for n in positions[name]))
            else:
                data = encode(im.convert("RGB"), quality=95, use_sharp_yuv=True) if name == "wall" else encode(im, True)
                (folder / f"{name}.{scale}.webp").write_bytes(data)
                inventory.append((scale, len(data)))
            photographs[scale, name] = im
            if scale == 1:
                continue
            file = next((p for pre in (f"{key}-{theme}-{name}", f"{key}-{name}", f"{system}-{name}", name)
                         for ext in (".shapes.json", "-shapes.json") if (p := root/(pre+ext)).is_file()), None)
            if mode in FLAT:
                relief = terminal(im, name, theme, 2)
            elif name in SMALLER:
                relief = smaller(name, large)
            else:
                # Both themes have the same geometry, and the forms are clearer in the light one.
                plan = photographs[1, name]
                if theme == "dark" and name != "wall":
                    plan = source(root, key, "light", 1, name).resize(plan.size, FILTER)
                relief = render(plan, im, part, system, theme, read(file) if file else None)
            large[name] = relief
            small = dry[name] = relief.resize((part["w"], part["h"]), Image.Resampling.BOX)
            if name in positions:
                clay.paste(relief, tuple(2*n for n in positions[name]))
            else:
                for suffix, picture, density in (("r", small, 1), ("r2", relief, 2)):
                    data = encode(picture, quality=88)
                    (folder / f"{name}.{suffix}.webp").write_bytes(data)
                    inventory.append((density, len(data)))
        data = encode(atlas, True)
        (folder / f"core.{scale}.webp").write_bytes(data)
        inventory.append((scale, len(data)))
    for suffix, picture, density in (("r", clay.resize(size, Image.Resampling.BOX), 1), ("r2", clay, 2)):
        data = encode(picture, quality=88)
        (folder / f"core.{suffix}.webp").write_bytes(data)
        inventory.append((density, len(data)))
    poster = None
    if key == "debian-desktop" or mode in FLAT:
        poster = Image.new("RGBA", (800, 500))
        order = sorted((p for p in parts if p["id"] in POSTER), key=lambda p: POSTER.index(p["id"])) if mode == "desktop" else core
        for p in order:
            x, y, name = p["x"], p["y"], p["id"]
            if name in ("files", "terminal", "dock-plain", "clock"):
                capsule = name in ("dock-plain", "clock")
                shadow = penumbra(p["w"], p["h"], 5 if capsule else 12,
                                  min(p["w"], p["h"])/2 if capsule else 3)
                poster.alpha_composite(shadow, (x-PAD, y-PAD))
            poster.alpha_composite(dry[name], (x, y))
    return key, theme, crop_rules(key, core, positions, size), poster, inventory


def first_paint(out, styles, posters):
    common = LICENCE+"\n"+"\n".join(styles)+"\n"+shadow_css()
    for width, tty, quality in ((800, 520, 83), (800, 400, 72), (720, 320, 65),
                                (640, 256, 57), (480, 192, 50), (320, 128, 43)):
        css = [common]
        for (key, theme), cover in posters.items():
            w = tty if key.rsplit("-", 1)[1] in FLAT else width
            data = encode(cover.convert("RGB").resize((w, w*5//8), FILTER), quality=quality)
            selector = "#sheet" if key == "debian-desktop" else f'#sheet[data-preview="{key}"]'
            css.append(f"{selector}{{--rr-{theme}:{uri(data)}}}")
        css.append('#sheet{--rr-first:var(--rr-light)}:root[data-theme="dark"] #sheet,'
                   '#sheet[data-rr-theme="dark"]{--rr-first:var(--rr-dark)}')
        css.append('@media(prefers-color-scheme:dark){:root:not([data-theme="light"]) '
                   '#sheet:not([data-rr-theme="light"]){--rr-first:var(--rr-dark)}}')
        payload = ("\n".join(css)+"\n").encode("utf-8")
        if len(payload) < 45000:
            (out/"inline.css").write_bytes(payload)
            return
    raise ValueError("Inline stylesheet exceeds 45 KB")


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: python prepare.py IN OUT")
    root, out = map(Path, sys.argv[1:])
    out.mkdir(parents=True, exist_ok=True)
    jobs = []
    for key, parts in read(root/"parts.json").items():
        if not parts:
            continue
        wall = next((p for p in parts if p["id"] == "wall"), None)
        sx, sy = (800/wall["w"], 500/wall["h"]) if wall else (1, 1)
        norm = [dict(p, x=round(p["x"]*sx), y=round(p["y"]*sy),
                     w=max(1, math.floor(p["w"]*sx+.5)), h=max(1, math.floor(p["h"]*sy+.5)))
                for p in parts]
        jobs.extend((root, out, key, theme, norm) for theme in ("light", "dark"))
    posters, styles = {}, {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        for key, theme, css, poster, sizes in pool.map(bake, jobs):
            styles[key] = css
            if poster is not None:
                posters[key, theme] = poster
            print(key, theme, "all programs and both surfaces, bytes 1x / 2x",
                  *[sum(n for s, n in sizes if s in (0, k)) for k in (1, 2)])
    first_paint(out, styles.values(), posters)


if __name__ == "__main__":
    main()
