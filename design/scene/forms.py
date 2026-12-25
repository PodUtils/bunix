# SPDX-License-Identifier: 0BSD
"""Find visible objects in a screenshot at its logical size."""
from dataclasses import dataclass

import numpy as np
from scipy import ndimage as nd


@dataclass(frozen=True)
class Box:
    x: int
    y: int
    w: int
    h: int

    @property
    def bottom(self):
        return self.y + self.h

    @property
    def right(self):
        return self.x + self.w

    def inner(self, n):
        return Box(self.x+n, self.y+n, self.w-2*n, self.h-2*n)

    def intersect(self, other):
        x, y = max(self.x, other.x), max(self.y, other.y)
        return Box(x, y, min(self.right, other.right)-x, min(self.bottom, other.bottom)-y)

    def overlaps(self, other):
        hit = self.intersect(other)
        return min(hit.w, hit.h) > 0

    def crop(self, array):
        return array[self.y:self.bottom, self.x:self.right]


def runs(bits):
    ends = np.flatnonzero(np.diff(np.pad(bits.astype(np.int8), 1)))
    return list(zip(ends[::2], ends[1::2]))


def components(mask):
    labels, _ = nd.label(mask, np.ones((3, 3), bool))
    return [Box(x.start, y.start, x.stop-x.start, y.stop-y.start)
            for pair in nd.find_objects(labels) if pair for y, x in [pair]]


def union(boxes):
    x, y = min(b.x for b in boxes), min(b.y for b in boxes)
    return Box(x, y, max(b.right for b in boxes)-x, max(b.bottom for b in boxes)-y)


class Drawing:
    def __init__(self, image, data):
        a = np.asarray(image)
        self.rgb = a[:, :, :3].astype(np.int16)
        self.alpha = a[:, :, 3] > 112
        self.bounds = Box(0, 0, *image.size)
        self.nodes = []
        for item in data or ():
            x, y, w, h = (float(item[k]) for k in ("x", "y", "w", "h"))
            b = Box(round(x), round(y), round(x+w)-round(x), round(y+h)-round(y))
            b = b.intersect(self.bounds)
            if min(b.w, b.h) > 0:
                role = item["role"].lower().replace("-", " ").replace("_", " ")
                self.nodes.append((role, b, str(item.get("text", "")).lower()))
        dx = np.max(abs(np.diff(self.rgb, axis=1, prepend=self.rgb[:, :1])), axis=2)
        edge = (dx > 23) & nd.binary_erosion(self.alpha)
        if self.alpha.mean() < .70:
            edge |= self.alpha & ~nd.binary_erosion(self.alpha)
        self.ink = edge & ~nd.binary_opening(edge, structure=np.ones((32, 1), bool))

    def nodes_of(self, *roles):
        return [(b, name) for role, b, name in self.nodes if role in roles]

    def first(self, *roles):
        return next((b for role, b, _ in self.nodes if role in roles), None)

    def lines(self, region, split=False):
        b = region.intersect(self.bounds)
        if min(b.w, b.h) <= 0:
            return []
        ink = b.crop(self.ink)
        rows = ink.sum(axis=1) >= 2
        rows[1:-1] |= rows[:-2] & rows[2:]
        out = []
        for top, end in runs(rows):
            if not 3 <= end-top <= 40:
                continue
            spans = runs(ink[top:end].any(axis=0))
            if not spans:
                continue
            start, right = spans[0]
            for lo, hi in spans[1:]:
                if split and lo-right > 11:
                    if right-start >= 4:
                        out.append(Box(b.x+start, b.y+top, right-start, end-top))
                    start = lo
                right = hi
            if right-start >= 4:
                out.append(Box(b.x+start, b.y+top, right-start, end-top))
        return out

    def paper(self):
        h, w = self.alpha.shape
        for u, v in ((.54, .69), (.54, .50), (.68, .61)):
            x, y = int(w*u), int(h*v)
            same = np.max(abs(self.rgb-self.rgb[y, x]), axis=2) < 9
            labels, _ = nd.label(same)
            label = int(labels[y, x])
            ys, xs = nd.find_objects(labels, max_label=label)[label-1]
            b = Box(xs.start, ys.start, xs.stop-xs.start, ys.stop-ys.start)
            if .36*w < b.w < .99*w and .34*h < b.h < .94*h:
                return b
        return None

    def islands(self, b):
        rgb, alpha = b.crop(self.rgb), b.crop(self.alpha)
        if not alpha.any():
            return []
        if alpha.mean() < .67:
            mask = alpha
        else:
            # The capsule colour is visible along the top and between discs.
            colors, counts = np.unique(rgb[alpha]//8, axis=0, return_counts=True)
            ground = colors[counts.argmax()]*8+4
            mask = (np.max(abs(rgb-ground), axis=2) > 22) & alpha
        mask = nd.binary_closing(np.pad(mask, 2), iterations=2)[2:-2, 2:-2]
        return [Box(b.x+p.x, b.y+p.y, p.w, p.h) for p in components(mask)
                if min(p.w, p.h) >= 12 and .52 < p.w/p.h < 1.95]


def window_top(d):
    b = d.first("title bar", "titlebar")
    if b is None:
        dy = np.max(abs(np.diff(d.rgb, axis=0)), axis=2)
        edges = np.flatnonzero((dy > 5).mean(axis=1) > .64)+1
        h = next((int(y) for y in edges if 14 <= y <= d.bounds.h*.20), min(28, d.bounds.h//8))
        b = Box(0, 0, d.bounds.w, h)
    forms = [("title", b)]
    buttons = d.nodes_of("title button")
    right = min((r.x for r, _ in buttons), default=int(b.w*.71))
    text = [r for r in d.lines(Box(b.x+4, b.y+2, right-b.x-5, b.h-4), True) if r.w >= 19]
    if text:
        forms.append(("caption", max(text, key=lambda r: r.w)))
    for r, _ in buttons:
        forms.append(("control", Box(round(r.x+r.w/2-3), round(r.y+r.h/2-3), 6, 6)))
    return b, forms


def browser(d, title):
    forms = []
    tab = d.first("page tab")
    nav = next((b for b, name in d.nodes_of("tool bar") if "navigat" in name), None)
    view = d.first("internal frame", "scroll pane")
    if view is None:
        top = nav.bottom if nav else title.bottom
        view = Box(3, top, d.bounds.w-6, d.bounds.h-top-3)
    if tab:
        # The accessibility target includes padding above and below the tab.
        t = Box(tab.x+1, tab.y+4, tab.w-2, tab.h-7)
        forms.append(("tab", t))
        labels = d.lines(t.inner(4), True)
        if labels:
            forms.append(("tab label", max(labels, key=lambda b: b.w)))
    address = d.first("combo box", "entry")
    if address:
        shells = [b for b, _ in d.nodes_of("section") if b.overlaps(address) and b.w >= address.w]
        forms.append(("address", min(shells, key=lambda b: b.w) if shells else address))
        lines = d.lines(address)
        if lines:
            forms.append(("address label", lines[0]))
    for b, name in d.nodes_of("button", "push button"):
        if nav and nav.overlaps(b) and name in ("back", "forward", "reload", "account", "firefox"):
            forms.append(("glyph", b.inner(3)))

    # Measure the band against the page margin below it. This also works
    # when the first few rows of the illustration are a single flat colour.
    rgb = view.crop(d.rgb)
    if min(rgb.shape[:2]) < 4:
        return forms
    margin = np.median(rgb[len(rgb)//2:, :3].reshape(-1, 3), axis=0)
    busy = (np.max(abs(rgb-margin), axis=2) > 13).mean(axis=1) > .42
    bands = runs(nd.binary_closing(np.pad(busy, 3), np.ones(5, bool))[3:-3])
    band = next(((a, b) for a, b in bands if a <= 5 and b-a >= 14), None)
    landmark = d.first("landmark")
    if band:
        end = view.y+band[1]
    elif landmark and view.y+12 < landmark.y < view.bottom:
        end = landmark.y
    else:
        end = view.y
    if end > view.y:
        forms.append(("banner", Box(view.x, view.y, view.w, end-view.y)))
    content = Box(view.x+3, end, view.w-6, view.bottom-end)
    lines = d.lines(content)
    for line in lines:
        forms.append(("headline" if line.h >= 17 else "line", line))
    return forms


def writer(d, title):
    forms = []
    menu = d.first("menu bar")
    if menu:
        forms.extend(("menu", b) for b in d.lines(menu.inner(2), True))
    page = d.paper()
    if page:
        forms.append(("paper", page))
    top = menu.bottom if menu else title.bottom
    region = page.inner(6) if page else Box(5, top, d.bounds.w-10, d.bounds.h-top-5)
    # Trust the pixels inside the page. Some exports also include hidden
    # menus and status text at their old coordinates.
    for line in d.lines(region, True):
        if line.w < 15:
            continue
        if forms and forms[-1][0] == "line":
            prev = forms[-1][1]
            if abs(prev.y+prev.h/2-line.y-line.h/2) < 3:
                forms[-1] = ("line", union([prev, line]))
                continue
        forms.append(("line", line))
    return forms


def shortcuts(d, kind, area):
    measured = d.islands(area)
    named = d.nodes_of("icon", "image", "folder", "file")
    glyphs = []
    for b, name in named:
        if not area.overlaps(b) or min(b.h, b.w) < 10 or b.w > max(110, area.w*.8):
            continue
        matches = [p for p in measured if b.overlaps(p) and p.w <= b.w+5 and p.h <= b.h+5]
        glyphs.append((max(matches, key=lambda p: p.w*p.h) if matches else b, name))
    for p in measured:
        if not any(p.overlaps(b) for b, _ in glyphs):
            glyphs.append((p, ""))
    glyphs.sort(key=lambda pair: pair[0].x if kind == "dock" else pair[0].y)
    forms = []
    dock_order = ("mark", "folder", "firefox", "prompt", "document", "picture")
    for i, (b, name) in enumerate(glyphs):
        if any(b.overlaps(q) for role, q in forms if role != "line"):
            continue
        patch = b.crop(d.rgb)
        if kind == "dock":
            sign = next((s for word, s in (("files", "folder"), ("firefox", "firefox"),
                         ("terminal", "prompt"), ("writer", "document"), ("editor", "document"),
                         ("image", "picture"), ("media", "picture"), ("menu", "mark")) if word in name),
                        dock_order[min(i, len(dock_order)-1)])
            role = "dock "+sign
        elif any(k in name for k in ("bin", "trash", "waste")):
            role = "bin"
        elif "firefox" in name or (kind == "icons" and (patch[:, :, 0] > patch[:, :, 1]+40).mean() > .08):
            role = "firefox"
        elif kind == "icons" and not name and np.ptp(patch, axis=2).mean() < 12:
            role = "bin"
        else:
            role = "document" if "." in name else "folder"
        forms.append((role, b))
        if kind != "dock":
            reach = max(35, int(b.w*1.2))
            region = Box(int(b.x+b.w/2)-reach, b.bottom, 2*reach, 25)
            labels = d.lines(region, True)
            if labels:
                forms.append(("line", min(labels, key=lambda p: abs(p.x+p.w/2-b.x-b.w/2))))
    return forms


def extract(d, kind):
    if kind == "wall":
        return []
    if kind.startswith("text"):
        return [("line", b) for b in d.lines(d.bounds)]
    if kind == "clock":
        return [("line", b) for b in d.lines(d.bounds.inner(4), True) if b.w > 9][:4]
    if kind in ("dock", "icons"):
        return shortcuts(d, kind, d.bounds)
    title, forms = window_top(d)
    area = Box(0, title.bottom, d.bounds.w, d.bounds.h-title.bottom)
    if kind == "firefox":
        return forms+browser(d, title)
    if kind == "writer":
        return forms+writer(d, title)
    if kind == "files":
        toolbar = d.first("tool bar", "toolbar")
        controls = [(b, n) for b, n in d.nodes_of("button", "push button", "toggle button")
                    if b.y >= title.bottom-2 and (not toolbar or toolbar.overlaps(b))
                    and b.h < 55 and b.w < 85]
        if toolbar is None and controls:
            toolbar = union([b for b, _ in controls])
        if toolbar is None:
            toolbar = Box(0, title.bottom, area.w, min(39, area.h//5))
        for b, _ in controls:
            if b.w < 45:
                forms.append(("glyph", b.inner(3)))
                continue
            # A wide button has a sign and a name.
            forms.append(("pill", b.inner(1)))
            labels = d.lines(b.inner(5))
            if labels:
                forms.append(("pill label", max(labels, key=lambda p: p.w)))
        if not controls:
            for b in d.lines(toolbar.inner(3), True):
                if 5 <= b.w <= 20:
                    forms.append(("glyph", b))
        if menu := d.first("menu bar"):
            forms.extend(("menu", b) for b in d.lines(menu.inner(2), True))
        # The path stands beside the buttons as text; the open folder is its last word, on a plate.
        right = max((b.right for b, _ in controls), default=toolbar.x)
        if controls and not any(role == "pill" for role, _ in forms):
            words = [b for b in d.lines(Box(right+4, toolbar.y+2, toolbar.right-right-8, toolbar.h-4), True) if b.w > 9]
            for b in words[:-1]:
                forms.append(("line", b))
            if words:
                here = words[-1]
                forms.append(("pill", Box(here.x-6, toolbar.y+6, here.w+12, toolbar.h-12)))
                forms.append(("pill label", here))
        # The names of the places at the side.
        for b, name in d.nodes_of("table cell"):
            if name:
                forms.extend(("line", l) for l in d.lines(b.inner(2)))
        for b, name in d.nodes_of("button", "push button"):
            if name and b.w >= 85 and not toolbar.overlaps(b):
                forms.extend(("line", l) for l in d.lines(Box(b.x+4, b.y+4, b.w-40, b.h-8)))
        foot = d.first("status bar")
        if foot:
            forms.extend(("line", l) for l in d.lines(Box(foot.x, foot.y, d.bounds.w-2*foot.x, foot.h), True) if l.w > 20)
        panes = [b for b, _ in d.nodes_of("scroll pane")]
        area = Box(0, toolbar.bottom, area.w, (foot.y if foot else d.bounds.h)-toolbar.bottom)
        if panes:
            pane = max(panes, key=lambda b: b.w*b.h)
            area = Box(pane.x, pane.y, pane.w-16, pane.h)
        return forms+shortcuts(d, kind, area)
    if kind == "picture":
        picture = next((b for b, _ in d.nodes_of("image", "picture") if b.w > area.w*.4), None)
        if picture:
            return forms+[("banner", picture)]
    return forms+[("line", b) for b in d.lines(area.inner(4), kind != "terminal") if b.w >= 9]
