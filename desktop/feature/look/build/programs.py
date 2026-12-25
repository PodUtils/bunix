#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""The icons of the programs, in each set that the user can choose.

A set is a list of directories of SVG files. A program that a set does not
know gets its own icon on a disc in a colour of the cloth, so that a set has
no holes; the set "disc" has only such ones."""
import io, os, re, subprocess
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageDraw
import icons

# Our own drawings. In Tela the whole disc of "Files" is the folder, and in the size of the dock nobody sees one.
OWN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "own")
SETS = {
    "tela": [OWN, "Tela-circle-icon-theme/src/scalable/apps", "Tela-circle-icon-theme/links/scalable/apps"],
    "numix": ["numix-icon-theme-circle/Numix-Circle/scalable/apps", "numix-icon-theme-circle/Numix-Circle/48/apps", "numix-icon-theme-circle/Numix-Circle/48x48/apps"],
    "fluent": ["Fluent-icon-theme/src/scalable/apps", "Fluent-icon-theme/links/scalable/apps"],
    "papirus": ["papirus-icon-theme/Papirus/64x64/apps", "papirus-icon-theme/Papirus/48x48/apps"],
    "disc": [],
}
DYES = "teal", "sand", "madder", "indigo", "moss", "petrol", "weld", "rose"
SIZES = 16, 24, 32, 36, 48


def find(dirs, names):
    for n in names:
        for d in dirs:
            p = os.path.realpath("%s/%s.svg" % (d, n))
            if os.path.exists(p):
                return p
    return None


def picture(path, px, c=None):
    """An SVG or PNG as a square of px, without a frame of empty pixels."""
    if path.endswith(".png"):
        im = Image.open(path).convert("RGBA")
    else:
        svg = open(path, encoding="utf-8").read()
        if c and (os.path.dirname(path) == OWN or re.search(r"file-manager|org.gnome.Nautilus|preferences-system|systemsettings", path)):  # what is ours has our colours
            svg = svg.replace("#5294e2", "#" + c["folder"]).replace("#2a4a72", "#" + c["folder-back"]).replace("fill=\"#fff\"", "fill=\"#%s\"" % c["linen"])
        r = subprocess.run(["rsvg-convert", "-w", "256", "-h", "256", "-a"], input=svg.encode(), capture_output=True, check=True)
        im = Image.open(io.BytesIO(r.stdout)).convert("RGBA")
    im = im.crop(im.getchannel("A").point(lambda a: 255 * (a > 24)).getbbox())
    side = max(im.size)
    square = Image.new("RGBA", (side, side))
    square.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return square.resize((px, px), Image.LANCZOS)


def disc(path, px, colour):
    big = Image.new("RGBA", (px * 8, px * 8))
    ImageDraw.Draw(big).ellipse((0, 0, px * 8 - 1, px * 8 - 1), fill="#" + colour)
    im, inner = big.resize((px, px), Image.LANCZOS), round(px * .62)
    im.alpha_composite(picture(path, inner), ((px - inner) // 2, (px - inner) // 2))
    return im


def make(out, root, table, own, c, dpis=(96, 120, 144)):
    """table: {id: names of icons}; own: a directory with the programs' icons."""
    plain = ["%s/%s" % (root, d) for d in SETS["papirus"]]
    os.makedirs(out, exist_ok=True)
    for name, dirs in SETS.items():
        dirs, jobs, holes = [os.path.join(root, d) for d in dirs], [], []
        for i, (app, names) in enumerate(table.items()):
            path = find(dirs, [app] + names)
            back = next((p for p in ("%s/%s.png" % (own, app), "%s/%s.svg" % (own, app)) if os.path.exists(p)), None) or find(plain, [app] + names)
            if not path:
                holes.append(app)
            colour = c["chalk"] if os.path.dirname(back) == own else c[DYES[i % len(DYES)]]
            jobs.append((app, path, back, colour))
        for dpi in dpis:
            sizes = [(n * dpi + 48) // 96 for n in SIZES]
            draw = lambda j: [(j[0], picture(j[1], s, c if name == "tela" else None) if j[1] else disc(j[2], s, j[3])) for s in sizes]
            with ThreadPoolExecutor() as pool:
                done = [p for l in pool.map(draw, jobs) for p in l]
            icons.write_pack("%s/%s-%d.bico" % (out, name, dpi), done)
        print("icons %s: own disc for %s" % (name, " ".join(holes) or "none"))


def painters(root, table, own, c, name="tela"):
    """{name of an icon: a function that draws it in a size}, for the icon theme of GTK."""
    dirs, plain, r = [os.path.join(root, d) for d in SETS[name]], ["%s/%s" % (root, d) for d in SETS["papirus"]], {}
    for i, (app, names) in enumerate(table.items()):
        path = find(dirs, [app] + names)
        back = next((p for p in ("%s/%s.png" % (own, app), "%s/%s.svg" % (own, app)) if os.path.exists(p)), None) or find(plain, [app] + names)
        draw = (lambda px, p=path: picture(p, px, c)) if path else (lambda px, p=back, k=c[DYES[i % len(DYES)]]: disc(p, px, k))
        for n in [app] + names:
            r.setdefault(n, draw)
    return r
