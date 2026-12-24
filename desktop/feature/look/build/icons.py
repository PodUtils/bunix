#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Icons: the pack of the shell, and the small theme for GTK programs.

PAPIRUS and LUCIDE are checkouts of the two projects. Only the icons that the
features use come into the image, as pictures of the sizes that are used: a
program in the guest never reads an SVG file for them."""
import io, os, re, struct, subprocess
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

SYMBOLS = {"volume": "volume-2", "muted": "volume-x", "quiet": "volume-1", "search": "search", "folder": "folder", "settings": "settings", "power": "power", "left": "chevron-left", "right": "chevron-right",
           "plus": "plus", "pin": "pin", "unpin": "pin-off", "close": "x", "moon": "moon", "sun": "sun", "image": "image", "monitor": "monitor", "terminal": "square-terminal", "user": "user",
           "mouse": "mouse", "keyboard": "keyboard", "check": "check", "bar": "panel-bottom", "text": "a-large-small", "info": "info", "minus": "minus", "square": "square"}
PLACES = {"folder": "folder", "folder-home": "user-home", "folder-pc": "folder-remote", "user-trash": "user-trash"}
FILES = {"f-text": "x-office-document", "f-table": "x-office-spreadsheet", "f-slides": "x-office-presentation", "f-pdf": "application-pdf", "f-image": "image-x-generic",
         "f-sound": "audio-x-generic", "f-video": "video-x-generic", "f-pack": "package-x-generic", "f-plain": "text-x-generic", "program": "application-x-executable"}
SIZES = 16, 24, 32, 48


class Papirus:
    """The drawing of Papirus that was made for a size, in our colours."""

    def __init__(self, root, c, colour="teal"):
        self.root, self.c, self.colour = root + "/Papirus", c, colour
        self.where = {}
        for size in (16, 22, 24, 32, 48, 64):
            for kind in ("actions", "apps", "categories", "devices", "mimetypes", "places", "status", "emblems"):
                d = "%s/%dx%d/%s" % (self.root, size, size, kind)
                if os.path.isdir(d):
                    for f in os.listdir(d):
                        self.where.setdefault(f[:-4], {})[size] = "%s/%s" % (d, f)

    def path(self, name, size):
        for n in (re.sub(r"^(folder|user)", r"\1-" + self.colour, name), name):
            have = {k: v for k, v in self.where.get(n, {}).items() if os.path.exists(v)}
            if have:
                return have.get(size) or have[min((k for k in have if k >= size), default=max(have))]
        return None

    def svg(self, name, size):
        p = self.path(name, size)
        if not p:
            return None
        s = open(os.path.realpath(p), encoding="utf-8").read()
        if "teal" in os.path.basename(p):  # the folders get the colours of the cloth
            for old, new in (("16a085", "folder"), ("12806a", "folder-back"), ("08382e", "linen"), ("e4e4e4", "chalk")):
                s = re.sub("#" + old, "#" + self.c[new], s, flags=re.I)
        return s


def draw(svg, w, h=None):
    r = subprocess.run(["rsvg-convert", "-w", str(w), "-h", str(h or w), "-a"], input=svg.encode(), capture_output=True, check=True)
    im = Image.open(io.BytesIO(r.stdout)).convert("RGBA")
    c = Image.new("RGBA", (w, h or w))
    c.paste(im, ((w - im.width) // 2, ((h or w) - im.height) // 2))
    return c


def write_pack(path, pictures):
    """pictures: (name, image). The form is told in shell/icons.c."""
    head, body, at = struct.pack("<4sI", b"BICO", len(pictures)), bytearray(), (8 + 56 * len(pictures) + 15) & ~15
    for name, im in pictures:
        head += struct.pack("<48sHHI", name.encode(), im.width, im.height, at + len(body))
        for r, g, b, a in im.getdata():
            body += bytes((b * a // 255, g * a // 255, r * a // 255, a))
    with open(path, "wb") as f:
        f.write(head.ljust(at, b"\0") + body)


def pack(out, papirus, lucide, mark, hem, dpi):
    s = lambda n: (n * dpi + 48) // 96
    jobs = [("s-" + n, s(z), open("%s/icons/%s.svg" % (lucide, f)).read().replace("currentColor", "#000")) for n, f in SYMBOLS.items() for z in (16, 18, 20)]
    jobs += [(n, s(z), papirus.svg(f, z)) for table, sizes in ((PLACES, SIZES), (FILES, (32,))) for n, f in table.items() for z in sizes]
    jobs += [("start", s(24), mark), ("start-round", s(36), round_mark(mark, papirus.c["folder-back"])), ("start-round", s(48), round_mark(mark, papirus.c["folder-back"]))]
    lost = sorted({n for n, _, d in jobs if d is None})
    if lost:
        raise SystemExit("icons: no drawing for " + ", ".join(lost))
    with ThreadPoolExecutor() as pool:
        done = list(pool.map(lambda j: (j[0], j[2] if isinstance(j[2], Image.Image) else draw(j[2], j[1])), jobs))
    done.append(("hem", Image.open(hem).convert("RGBA")))
    write_pack(out, done)


def round_mark(mark, disc):
    """The mark on a dark disc, for the dock with round icons."""
    paths = re.findall(r"<path[^>]*/>", mark)
    paths = [re.sub(r'fill="[^"]*"', 'fill="%s"' % f, p) for p, f in zip(paths, ("#9fc4bf", "#d9b98a"))]
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="24" fill="#%s"/><g transform="translate(10 10) scale(1.1667)">%s</g></svg>' % (disc, "".join(paths))


def thumbs(out, pictures, w=172, h=96):
    """pictures: (id, file). For the page of the wallpapers, in one pack."""
    done = []
    for name, path in pictures:
        im = Image.open(path).convert("RGB")
        s = max(w / im.width, h / im.height)
        im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
        done.append((name, im.crop((im.width - w, (im.height - h) // 2, im.width, (im.height + h) // 2)).convert("RGBA")))
    write_pack(out, done)
