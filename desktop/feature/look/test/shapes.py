#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""shapes.py PID-NAME X Y W H SCALE OUT.json : what is in a window, and where, for drawings of the interface.

The program must run with the accessibility bridge (GTK 3 has it built in).
Places are in logical pixels from the upper left corner of the window with its
frame (X Y W H is the frame on the screen, in real pixels). The parts of the
frame come from our theme: title, buttons, border."""
import json, sys
import pyatspi

name, out, scale = sys.argv[1], sys.argv[7], int(sys.argv[6])
X, Y, W, H = map(int, sys.argv[2:6])
found = []


def add(role, x, y, w, h, text=""):
    if w > 0 and h > 0:
        found.append({"role": role, "x": round(x, 1), "y": round(y, 1), "w": round(w, 1), "h": round(h, 1), **({"text": text} if text else {})})


def extents(o):
    try:
        e = o.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
        return e.x, e.y, e.width, e.height
    except (NotImplementedError, AttributeError):
        return None


def text_lines(o, role):
    """Each line of a text with its own box."""
    try:
        t = o.queryText()
    except NotImplementedError:
        return False
    at, n, seen = 0, t.characterCount, 0
    while at < n and seen < 60:
        line, a, b = t.getTextAtOffset(at, pyatspi.TEXT_BOUNDARY_LINE_START)
        if b <= at:
            break
        words = line.rstrip("\n ")
        if words:
            x, y, w, h = t.getRangeExtents(a, a + len(words), pyatspi.DESKTOP_COORDS)
            put(role, (x, y, w, h), words)
            seen += 1
        at = b
    return seen > 0


def put(role, box, text=""):
    # GTK tells logical pixels at scale 2, the frame is known in real ones.
    x, y, w, h = box
    x, y = x - X / scale, y - Y / scale
    if x + w <= 0 or y + h <= 0 or x >= W / scale or y >= H / scale:
        return
    add(role, x, y, w, h, text)


def walk(o, depth=0):
    if depth > 25:
        return
    try:
        s = o.getState()
        if not s.contains(pyatspi.STATE_SHOWING) and depth > 1:
            return
        role = o.getRoleName()
    except Exception:
        return
    box = extents(o)
    if box and role not in ("filler", "application", "panel", "root pane", "layered pane", "redundant object", "unknown") and box[2] > 0:
        lines = role in ("text", "terminal", "paragraph", "label", "entry", "heading") and text_lines(o, "text line")
        if not lines or role in ("entry", "terminal"):
            put(role, box, (o.name or "")[:80])
    for i in range(min(o.childCount, 400)):
        try:
            c = o.getChildAtIndex(i)
        except Exception:
            continue
        if c:
            walk(c, depth + 1)


add("window", 0, 0, W / scale, H / scale)
add("title bar", 0, 0, W / scale, 36)
for i, b in enumerate(("close", "maximize", "minimize")):
    add("title button", W / scale - 4 - 46 * (i + 1), 4, 46, 32, b)
add("title icon", 14, 12, 16, 16)
for app in pyatspi.Registry.getDesktop(0):
    if app and name in (app.name or "").lower():
        walk(app)
with open(out, "w") as f:
    json.dump(found, f, indent=1, ensure_ascii=False)
print(len(found), "shapes in", out)
