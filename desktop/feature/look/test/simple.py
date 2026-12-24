#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""simple.py OUT : the simple look (setup: "Simple look") with the file manager, 800x500, with once and twice the pixels.

It starts IceWM as `web-desktop look simple` lets it start, without the shell
of the look. One picture serves light and dark, for this look has only one."""
import sys, time
sys.argv, out = sys.argv[:1] + ["debian", "light", sys.argv[1]], sys.argv[1]
import parts
from PIL import Image

for scale in (1, 2):
    parts.W, parts.H = 800 * scale, 500 * scale
    parts.env.update({"DISPLAY": ":%d" % (90 + scale), "XCURSOR_SIZE": str(24 * scale), "GSETTINGS_BACKEND": "keyfile"})
    x = parts.start("Xvfb", parts.env["DISPLAY"], "-screen", "0", "%dx%dx24" % (parts.W, parts.H), "-nolisten", "tcp", "-noreset")
    parts.until("Xvfb", lambda: parts.run("xdpyinfo"))
    parts.run("xrdb", "-nocpp", "-merge", input="Xft.dpi: %d\nXcursor.size: %d\n" % (96 * scale, 24 * scale))
    parts.start("icewm", "--replace", "--config=/usr/share/bunix/simple/preferences", "--theme=web/default.theme", clock=True)
    time.sleep(3)
    files = parts.start("dbus-run-session", "--", "pcmanfm", parts.home)
    win = parts.until("pcmanfm", lambda: next((w for w, (k, _) in parts.windows().items() if "pcmanfm" in k), None), 60)
    time.sleep(3)
    parts.run("wmctrl", "-i", "-r", win, "-b", "remove,maximized_vert,maximized_horz")
    parts.run("wmctrl", "-i", "-r", win, "-e", "0,%d,%d,%d,%d" % (106 * scale, 60 * scale, 587 * scale, 320 * scale))
    parts.run("xdotool", "mousemove", str(parts.W - 2), "2")
    time.sleep(2)
    im = Image.fromarray(parts.still())
    if im.getextrema() == ((0, 0),) * 3:
        sys.exit("simple: the screen is black")
    im.save("%s/debian-simple-%dx.png" % (out, scale), optimize=True)
    print("part debian-simple-%dx.png" % scale, *parts.frame(win), flush=True)
    parts.close(files, win)
    for p in reversed(parts.running):
        p.terminate()
    parts.running.clear()
    time.sleep(1)
