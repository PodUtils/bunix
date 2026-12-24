# SPDX-License-Identifier: 0BSD
"""The dock and the icons of a desktop without Firefox or Writer.

The real shell leaves out a program that is not installed. One photograph has
all of them, so the smaller ones are made of its own pixels: a dock of the
same height with fewer discs, and the icons without a gap."""
import numpy as np
from PIL import Image

# In the photograph of 1x: the first disc has its centre at 30, and each next one is 50 further.
DISCS = ("menu", "files", "firefox", "terminal", "writer")
FIRST, STEP, REACH = 30, 50, 22
# The rows of Firefox and its name, one place of the desktop (desk.c: 96).
ROWS = 75, 171


def dock(im, without):
    k = im.height // 52
    a = np.asarray(im).copy()
    yy, xx = np.ogrid[:a.shape[0], :a.shape[1]]
    keep = [i for i, name in enumerate(DISCS) if name not in without]
    tiles = {}
    blank = a.copy()
    for i in range(len(DISCS)):
        x = (FIRST + i*STEP)*k
        disc = np.hypot(xx+.5-x, yy+.5-a.shape[0]/2) <= REACH*k
        tiles[i] = disc[:, x-REACH*k:x+REACH*k], a[:, x-REACH*k:x+REACH*k].copy()
        # Between two discs is only the bar.
        side = a[:, (FIRST+STEP//2)*k][:, None]
        blank = np.where(disc[:, :, None], side, blank)
    cut = (len(DISCS)-len(keep))*STEP*k
    middle = a.shape[1]//2
    out = np.concatenate((blank[:, :middle-cut//2], blank[:, middle+cut-cut//2:]), 1)
    for place, i in enumerate(keep):
        x = (FIRST + place*STEP)*k
        mask, tile = tiles[i]
        part = out[:, x-REACH*k:x+REACH*k]
        part[mask] = tile[mask]
    return Image.fromarray(out)


def icons(im, _without):
    k = im.height // 257
    a = np.asarray(im)
    return Image.fromarray(np.concatenate((a[:ROWS[0]*k], a[ROWS[1]*k:]), 0))


# The name of a part: the photograph, what it leaves out, and its size.
SMALLER = {
    "dock-browser": (dock, "dock", ("writer",)),
    "dock-office": (dock, "dock", ("firefox",)),
    "dock-plain": (dock, "dock", ("firefox", "writer")),
    "icons-plain": (icons, "icons", ("firefox",)),
}


def smaller(name, pictures):
    make, whole, without = SMALLER[name]
    return make(pictures[whole], without)
