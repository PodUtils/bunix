# SPDX-License-Identifier: 0BSD
"""Light the relief in logical pixels. Colour photographs bypass this module."""
import math

import numpy as np
from PIL import Image
from scipy import ndimage as nd
from scipy.signal import find_peaks

from forms import Box, Drawing, extract, runs
from marks import outline, shoulder, stamp, toolbar_glyph


def dune_paths(rgb):
    rgb = nd.gaussian_filter(rgb.astype(np.float32), (1.05, 1.4, 0))
    _, w = rgb.shape[:2]
    delta = np.linalg.norm(rgb[2:]-rgb[:-2], axis=2)
    tracks = []
    for x in range(0, w, 4):
        response = delta[:, max(0, x-2):min(w, x+3)].mean(axis=1)
        ys, info = find_peaks(response, prominence=3.1, distance=8)
        used = set()
        for index in np.argsort(-info["prominences"]):
            y = int(ys[index])+1
            nearest, cost = None, float("inf")
            for i, points in enumerate(tracks):
                last, prev = points[-1], points[max(0, len(points)-4)]
                gap = x-last[0]
                if i in used or not 0 < gap <= 20:
                    continue
                slope = (last[1]-prev[1])/max(1, last[0]-prev[0])
                error = abs(last[1]+slope*gap-y)
                if error < min(4+gap*.65, cost):
                    nearest, cost = i, error
            if nearest is None:
                nearest = len(tracks)
                tracks.append([])
            tracks[nearest].append((x, y, float(response[y-1])))
            used.add(nearest)
    tracks = [t for t in tracks if len(t) >= max(10, w//44)]
    tracks.sort(key=lambda t: -len(t)*np.median([p[2] for p in t]))
    paths = []
    xs = np.arange(w)
    for track in tracks[:7]:
        tx, ty, _ = np.array(track).T
        path = np.interp(xs, tx, ty)
        span = min(6, len(tx)-1)
        for i, j, mask in ((0, span, xs < tx[0]), (-1, -1-span, xs > tx[-1])):
            slope = (ty[i]-ty[j])/(tx[i]-tx[j])
            path[mask] = ty[i]+(xs[mask]-tx[i])*slope
        paths.append(nd.gaussian_filter1d(path, 3).astype(np.float32))
    return paths


PALETTE = np.array([(243, 234, 217), (217, 195, 154), (72, 127, 128),
                    (31, 76, 86), (138, 74, 85), (193, 113, 79), (111, 143, 90)])


def illustration(rgb, k):
    """Heights, and a mask of the marks that differ by their tone only."""
    # Palette regions describe the garden even when the page crops its SVG.
    errors = np.sum((rgb[:, :, None, :].astype(np.float32)-PALETTE)**2, axis=3)
    labels = nd.median_filter(errors.argmin(axis=2), size=2*k-1)
    if (errors.min(axis=2) < 24**2).mean() > .75 and (labels == 6).mean() > .012:
        boxes = labels == 5
        top = int(np.argmax(boxes.mean(axis=1) > .2)) or len(labels)
        above = np.arange(len(labels))[:, None] < top
        # A plant is one silhouette. Veins and stems would be thinner than their own shadow.
        plants = np.isin(labels, (3, 4, 6)) & above & ~(labels == 2)
        plants = nd.binary_opening(nd.binary_closing(plants, iterations=k), iterations=k)
        fruit = nd.binary_opening((labels == 4) & above, iterations=2*k)
        z = 1.7*shoulder(plants, 1.5*k)+2.2*shoulder(fruit, 3.4*k)
        rail = nd.binary_opening((labels == 2), iterations=k)
        z = np.maximum(z, 2.6*shoulder(rail, 1.6*k))
        planters = nd.binary_closing((np.isin(labels, (4, 5))) & ~above, iterations=3*k)
        return np.maximum(z, 5.2*shoulder(planters, 2.6*k)), np.zeros_like(z)
    small = np.asarray(Image.fromarray(rgb.astype(np.uint8)).resize((rgb.shape[1]//k, rgb.shape[0]//k), Image.Resampling.BOX))
    z = np.zeros(rgb.shape[:2], np.float32)
    yy = (np.arange(len(z))[:, None]+.5)/k
    for path in dune_paths(small):
        path = np.interp((np.arange(z.shape[1])+.5)/k, np.arange(len(path))+.5, path)
        u = np.clip((path[None, :]-yy+2)/5, 0, 1)
        z += 2.6*u*u*(3-2*u)
    if z.max() < .1:
        labels = nd.median_filter(np.asarray(Image.fromarray(rgb.astype(np.uint8)).quantize(colors=6)), size=5)
        for i in np.unique(labels):
            mask = labels == i
            if mask.mean() > .025:
                z += shoulder(mask, 3*k)*(1.2+.52*int(i))
    return z, np.zeros_like(z)


class Mould:
    """A height for each place, in logical pixels, on a grid with k steps for each of them."""
    def __init__(self, w, h, k):
        self.k = k
        self.x = (np.arange(w*k, dtype=np.float32)[None, :]+.5)/k
        self.y = (np.arange(h*k, dtype=np.float32)[:, None]+.5)/k
        self.z = np.zeros((h*k, w*k), np.float32)
        self.cover = np.zeros_like(self.z)
        self.tone = np.zeros_like(self.z)
        self.bounds = Box(0, 0, w, h)

    def at(self, b):
        k = self.k
        return np.s_[b.y*k:b.bottom*k, b.x*k:b.right*k]

    def shape(self, x, y, w, h, radius, height, bevel, level=0):
        if min(w, h) <= 0:
            return
        k = self.k
        left, top = max(0, math.floor(x*k)), max(0, math.floor(y*k))
        right = min(self.bounds.w*k, math.ceil((x+w)*k))
        bottom = min(self.bounds.h*k, math.ceil((y+h)*k))
        if left >= right or top >= bottom:
            return
        sl = np.s_[top:bottom, left:right]
        r = min(radius, w/2, h/2)
        dx = abs(self.x[:, left:right]-(x+w/2))-w/2+r
        dy = abs(self.y[top:bottom]-(y+h/2))-h/2+r
        d = r-np.hypot(np.maximum(dx, 0), np.maximum(dy, 0))-np.minimum(np.maximum(dx, dy), 0)
        a = np.clip(d*k+.5, 0, 1)
        u = np.clip(d/min(bevel, w/2, h/2), 0, 1)
        face = (level+height*np.sqrt(u*(2-u)))*a
        self.z[sl] = np.maximum(self.z[sl], face)
        self.cover[sl] = np.maximum(self.cover[sl], a)

    def mark(self, b, relief, height, level=0):
        z, cover = self.z[self.at(b)], self.cover[self.at(b)]
        mask = np.clip(relief*2, 0, 1)
        np.maximum(z, level*mask+height*relief, out=z)
        np.maximum(cover, mask, out=cover)

    def inlay(self, b, mask, strength=1):
        """A sign with thin strokes is a change of tone. An edge of its own would be larger than the stroke."""
        np.maximum(self.tone[self.at(b)], mask*strength, out=self.tone[self.at(b)])
        np.maximum(self.cover[self.at(b)], mask, out=self.cover[self.at(b)])

    def icon(self, role, b):
        k = self.k
        disc = role.startswith("dock ") or role == "firefox"
        name = role.removeprefix("dock ")
        if disc:
            size = min(b.w, b.h)
            self.shape(b.x+(b.w-size)/2, b.y+(b.h-size)/2, size, size, size/2, 3.4, 3.4)
            size = max(4, round(size*(.6 if name != "firefox" else .7)))
            b = Box(round(b.x+(b.w-size)/2), round(b.y+(b.h-size)/2), size, size)
            self.inlay(b, np.asarray(outline(name).resize((b.w*k, b.h*k), Image.Resampling.LANCZOS))/255)
            return
        self.mark(b, stamp(name, b.w*k, b.h*k, k), 4.9)
        if name == "folder":
            self.shape(b.x+b.w*.06, b.y+b.h*.43, b.w*.88, b.h*.41, 2.4, 1.1, 1.8, 4.9)
        elif name == "bin":
            for u in (.40, .54, .67):
                left, top = round((b.x+b.w*u)*k), round((b.y+.42*b.h)*k)
                self.tone[top:round((b.y+b.h*.80)*k), left:left+round(1.6*k)] = .8

    def apply(self, role, b, rgb, level):
        b = b.intersect(self.bounds)
        if min(b.w, b.h) <= 0:
            return
        x, y, w, h = b.x, b.y, b.w, b.h
        if role in ("line", "menu", "caption", "headline", "tab label", "address label", "pill label"):
            thick = {"line": 6.2, "headline": 9, "menu": 4.6}.get(role, 4.1)
            self.shape(x, y+(h-thick)/2, w, thick, thick/2, 2.25, thick/2, level)
        elif role in ("title", "paper", "control", "tab", "address", "pill"):
            radius, up, bevel = {"title": (2, .8, 4), "paper": (2, 2.1, 3),
                                 "control": (4, 2.1, 2), "tab": (8, 3.1, 3.3), "pill": (4, 1.5, 2.6),
                                 "address": (12, 2.15, 3.7)}[role]
            self.shape(x, y, w, h, radius, up, bevel)
        elif role == "banner":
            self.shape(x, y, w, h, 1.5, 1.2, 2)
            z, tone = illustration(rgb[self.at(b)], self.k)
            self.z[self.at(b)] += z
            self.tone[self.at(b)] += tone
        elif role == "glyph":
            self.inlay(b, toolbar_glyph(rgb[self.at(b)]))
        else:
            self.icon(role, b)


def illuminate(m, layer, dark, wall):
    k = m.k
    z = nd.gaussian_filter(m.z, .5*k)
    gy = np.gradient(z, axis=0)*k if z.shape[0] > 1 else np.zeros_like(z)
    gx = np.gradient(z, axis=1)*k if z.shape[1] > 1 else np.zeros_like(z)
    inv = 1/np.sqrt(1+gx*gx+gy*gy)
    h, w = z.shape
    pad = 48*k
    terrain = np.pad(z, pad, mode="edge")
    direct = np.zeros_like(z)
    visible = np.zeros_like(z)
    for az, slope in ((.50, .36), (.82, .32), (.65, .43), (1.03, .47),
                      (.40, .57), (.74, .65), (.95, .72), (.58, .82)):
        dx, dy = math.cos(az), math.sin(az)
        horizon = np.zeros_like(z)
        for reach in (1, 2, 3.5, 5, 7.5, 10, 14, 20, 28, 39, 47):
            x, y = pad-round(dx*reach*k), pad-round(dy*reach*k)
            horizon = np.maximum(horizon, terrain[y:y+h, x:x+w]-z-reach*slope)
        vis = np.clip(1-horizon*1.6, 0, 1)
        direct += np.maximum(0, (dx*gx+dy*gy+slope)*inv)*vis/math.sqrt(1+slope*slope)
        visible += vis
    direct /= 8
    visible /= 8
    x, y = (layer["x"]+m.x)/800, (layer["y"]+m.y)/500
    lamp = 1/(1+.55*(x+.12)**2+.48*(y+.16)**2)
    cavity = np.maximum(0, nd.gaussian_filter(z, 3.5*k)-z)
    sky = (.55+.45*inv)*np.exp(-.24*cavity)
    if dark:
        fill = np.array((.033, .051, .050) if wall else (.055, .076, .072))
        glaze = np.array((.23, .32, .30) if wall else (.37, .49, .44))
        radiance = fill*(.55+.45*sky[:, :, None])+glaze*(lamp*direct*1.30)[:, :, None]
        half = np.clip((.50*gx+.39*gy+.77)*inv, 0, 1)**18
        radiance += (.08*half*visible*lamp)[:, :, None]
    else:
        fill = np.array((.28, .263, .235) if wall else (.36, .337, .305))
        glaze = np.array((.89, .91, .90) if wall else (1.13, 1.15, 1.14))
        radiance = fill*(.37+.63*sky[:, :, None])+glaze*(lamp*direct*1.29)[:, :, None]
    radiance *= (1+(.62 if dark else -.46)*np.clip(nd.gaussian_filter(m.tone, .3*k), 0, 1))[:, :, None]
    srgb = np.maximum(0, 1.055*np.maximum(radiance, 0)**(1/2.4)-.055)
    return (np.clip(srgb, 0, 1)*255+.5).astype(np.uint8), visible


def terminal_mark(d, m, forms):
    top = next((b.bottom for r, b in forms if r == "title"), 0)+2
    end = int(d.bounds.h*.83)
    ink = d.ink[top:end]
    if len(ink) > 45:
        for left, right in runs(ink.sum(axis=0) <= 1):
            if not (.23*d.bounds.w < left < .66*d.bounds.w and right-left > 6):
                continue
            island = ink[:, :left]
            if len(runs(island.any(axis=1))) < 6:
                continue
            mask = np.clip((nd.gaussian_filter(island.astype(np.float32), (3, 2.6))-.065)*7, 0, 1)
            if mask.sum() >= 100:
                m.z[top*m.k:end*m.k, :left*m.k] += nd.zoom(mask, m.k, order=1)*4.7
                forms = [(r, b) for r, b in forms if r != "line" or b.y < top or b.y >= end]
                region = Box(right, top, d.bounds.w-right, end-top)
                return forms+[("line", b) for b in d.lines(region)]
    return forms


def terminal(image, kind, theme, k):
    """A terminal is a plate with a calm bar for each run of text, and its rhythm is what one knows."""
    dark, (w, h) = theme == "dark", (image.width//k, image.height//k)
    ink = np.array((138, 156, 149) if dark else (190, 181, 164))
    if kind == "wall":
        t = (np.arange(w*k)[None, :]/(w*k)+np.arange(h*k)[:, None]/(h*k))[:, :, None]/2
        a, b = np.array(((115, 133, 128), (92, 110, 106)) if dark else ((247, 244, 236), (226, 221, 208)))
        rgb = a+(b-a)*t+np.random.default_rng(1).random((h*k, w*k, 1))-.5
        return Image.fromarray(np.dstack((rgb, np.full((h*k, w*k), 255))).round().astype(np.uint8))
    a = np.asarray(image).astype(int)
    ground = a[-1, -1]
    marks = (a[:, :, 3] > 90) & ((ground[3] < 80) | (abs(a[:, :, :3]-ground[:3]).max(axis=2) > 26))
    m = Mould(w, h, k)
    for top, bottom in runs(nd.binary_closing(np.pad(marks.any(axis=1), 2*k), np.ones(2*k+1, bool))[2*k:-2*k]):
        if bottom-top < 2*k:
            continue
        spans = []
        for left, right in runs(marks[top:bottom].any(axis=0)):
            if spans and left-spans[-1][1] <= 12*k:
                spans[-1][1] = right
            else:
                spans.append([left, right])
        for left, right in spans:
            block = marks[top:bottom, left:right].mean() > .9
            thick = (bottom-top)/k if block else min(5, max(2, (bottom-top)/k*.32))
            if right-left >= 2*k:
                m.shape(left/k, (top+bottom)/2/k-thick/2, (right-left)/k, thick, 1 if block else thick/2, 1, 1)
    return Image.fromarray(np.dstack((np.broadcast_to(ink, (h*k, w*k, 3)), m.cover*255)).round().astype(np.uint8))


def render(image, large, layer, system, theme, data):
    """`image` is the photograph at logical size, where the forms are found; `large` has k pixels for each."""
    kind = layer["id"]
    w, h = image.size
    k = large.width//w
    wall = kind == "wall"
    d = Drawing(image, data)
    rgb = np.asarray(large.convert("RGB"))
    m = Mould(w, h, k)
    if wall:
        for path in dune_paths(d.rgb):
            dist = np.interp(m.x[0], np.arange(w)+.5, path)[None, :]-m.y
            t = np.clip((dist+3)/10, 0, 1)
            m.z += 9.3*t*t*(3-2*t)+2.6*np.exp(-((dist-11)/20)**2)
    forms = extract(d, kind)
    if kind == "terminal" and system == "debian":
        forms = terminal_mark(d, m, forms)
    paper = next((b for r, b in forms if r == "paper"), None)
    for role, b in forms:
        level = {"tab label": 3.1, "address label": 2.15, "caption": .8, "pill label": 1.5}.get(role, 0)
        if role == "line" and paper and paper.overlaps(b):
            level = 2.1
        m.apply(role, b, rgb, level)
    dark = theme == "dark"
    colour, visibility = illuminate(m, layer, dark, wall)
    alpha = np.asarray(large.getchannel("A"))
    if kind == "icons":
        cover = m.cover
        shadow = (1-visibility)*(.30 if dark else .22)
        a = cover+(1-cover)*shadow
        ink = np.array((18, 25, 24) if dark else (96, 88, 76))
        colour = ((colour*cover[:, :, None]+ink*((1-cover)*shadow)[:, :, None])
                  / np.maximum(a[:, :, None], .001)).astype(np.uint8)
        alpha = (a*255+.5).astype(np.uint8)
    return Image.fromarray(np.dstack((colour, alpha)))
