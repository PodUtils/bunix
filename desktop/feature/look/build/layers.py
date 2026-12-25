#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""layers.py SYSTEM MODE OUT.png [WIDTH HEIGHT] : our own wallpapers.

Some large, calm sheets of colour that lie on each other, each with a soft
shadow on the one below. Each system has its own shape and its own colours:
waves for Debian, circles for Ubuntu, arches for Arch, mountains for Alpine.
The upper left is quiet for the icons, the lower edge for the dock. All of it
is computed, so each size and each colour can be made again."""
import sys
import numpy as np
from PIL import Image

# The ground, then the sheets from the back to the front.
COLOURS = {
    "debian": {"light": "f0eadb e7dcc4 d3c19c 8fb0ab 487f80 914746 2f5d60 1f4248", "dark": "1b2426 1f2d2f 26393b 2c4b4e 35656a 8a4a4a 24474b 152c30"},
    "ubuntu": {"light": "f6e9dc f1d8c0 e9bd8f dd9a62 c46f48 8d3f4d 6b2f43 4a2136", "dark": "241820 2e1d27 3d2430 562e38 7d3f3a b0603f 4b2434 1e121b"},
    "arch": {"light": "eef1f6 dde5f0 bfd0e6 90b0d6 5b86bd c9925f 33609a 1f4272", "dark": "151b27 1a2434 213149 294267 365a90 b07c4e 1f3a63 10192a"},
    "alpine": {"light": "f1f0e2 e6e6cc cfd6ac a7ba84 7a9a62 c98f45 4f7347 2f4f35", "dark": "181f1a 1e2922 273629 344b36 49694a b0803c 2a4531 111a14"},
}


def waves(x, y, w):
    """Long curves that go up to the right."""
    for a, b, c, k, s in ((430, -.20, 90, .0030, .3), (560, -.26, 105, .0032, .9), (665, -.24, 100, .0033, 1.5), (745, -.22, 95, .0035, 2.1), (838, -.21, 90, .0036, 2.6), (858, -.21, 90, .0036, 2.6), (960, -.12, 70, .0038, 3.3)):
        t = x - w / 2
        yield y - (a + b * t + c * np.sin(k * t + s))


def circles(x, y, w):
    """Rings around a point at the lower right."""
    for r in (980, 830, 690, 560, 445, 425, 300):
        yield r - np.hypot(x - w * .80, y - 860)


def arches(x, y, w):
    """High arches, one in the other."""
    for r, h in ((640, 860), (535, 745), (435, 630), (340, 515), (252, 405), (236, 385), (150, 265)):
        t = np.abs(x - w * .64) / r
        yield (y - (1010 - h * (1 - np.minimum(t, 1.6) ** 2.6))) * .9


def mountains(x, y, w):
    """Ridges, each with one summit; the edges are straight and a little soft."""
    for px, py, left, right in ((.70, 250, .50, .62), (.40, 430, .42, .36), (.86, 440, .52, .60), (.60, 560, .40, .46), (.24, 676, .34, .30), (.24, 694, .34, .30), (.76, 790, .22, .26)):
        t = x - px * w
        slope = np.where(t < 0, -t * left, t * right)
        yield y - (py + np.sqrt(slope * slope + 26 * 26) - 26)


SHAPES = {"debian": waves, "ubuntu": circles, "arch": arches, "alpine": mountains}


def main(system, mode, out, w=3840, h=2400):
    s, dark = h / 1000, mode == "dark"
    y, x = np.mgrid[0:h, 0:w].astype(np.float32) / s
    colours = [np.array([int(c[i:i + 2], 16) for i in (0, 2, 4)], np.float32) for c in COLOURS[system][mode].split()]
    # A little light from the upper left on everything.
    light = 1.03 - .07 * (x / (w / s) * .5 + y / 1000 * .5)
    col = colours[0] * light[..., None]
    for c, f in zip(colours[1:], SHAPES[system](x, y, w / s)):
        gy, gx = np.gradient(f, 1 / s)
        d = f / np.maximum(np.hypot(gx, gy), .2)  # the distance to the edge
        shadow = np.exp(-np.maximum(-d, 0) / 34) * (.34 if dark else .20)
        col *= (1 - np.where(d < 1, shadow, 0))[..., None]
        sheet = c * (light * (1 + (.16 if dark else .07) * np.exp(-np.maximum(d, 0) / 190)))[..., None]
        inside = np.clip(d * s + .5, 0, 1)[..., None]
        col = col * (1 - inside) + sheet * inside
    col += np.random.default_rng(5).normal(0, .8, (h, w, 1))
    Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)).save(out)


if __name__ == "__main__":
    main(*sys.argv[1:4], *map(int, sys.argv[4:6]))
