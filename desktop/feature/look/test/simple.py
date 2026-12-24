#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""simple.py OUT : the simple look (setup: "Simple look") with the file manager, 800x500.

It starts IceWM as `web-desktop look simple` lets it start, without the shell
of the look. One picture serves light and dark and each screen, for this look has only one
and does not grow with the screen."""
import os, re, sys, time
sys.argv, out = sys.argv[:1] + ["debian", "light", sys.argv[1]], sys.argv[1]
import parts
from PIL import Image

parts.W, parts.H = 800, 500
parts.env.update({"DISPLAY": ":91", "XCURSOR_SIZE": "24", "GSETTINGS_BACKEND": "keyfile"})
x = parts.start("Xvfb", parts.env["DISPLAY"], "-screen", "0", "%dx%dx24" % (parts.W, parts.H), "-nolisten", "tcp", "-noreset")
parts.until("Xvfb", lambda: parts.run("xdpyinfo"))
parts.run("xrdb", "-nocpp", "-merge", input="Xft.dpi: 96\nXcursor.size: 24\n")
# The background comes from the unit of the X server.
unit = open("/usr/lib/systemd/user/web-desktop-x.service").read()
parts.run("xsetroot", "-solid", re.search(r"xsetroot .*-solid (#[0-9a-f]{6})", unit)[1])
# IceWM shows only what is installed. The picture serves each choice, so it has no Firefox.
os.makedirs(parts.home + "/.icewm", exist_ok=True)
with open("/etc/X11/icewm/toolbar") as every, open(parts.home + "/.icewm/toolbar", "w") as mine:
    mine.writelines(l for l in every if "firefox" not in l.lower())
parts.start("icewm", "--replace", "--config=/usr/share/bunix/simple/preferences", "--theme=web/default.theme", clock=True)
time.sleep(3)
files = parts.start("dbus-run-session", "--", "pcmanfm", parts.home)
win = parts.until("pcmanfm", lambda: next((w for w, (k, _) in parts.windows().items() if "pcmanfm" in k), None), 60)
time.sleep(3)
parts.run("wmctrl", "-i", "-r", win, "-b", "remove,maximized_vert,maximized_horz")
parts.run("wmctrl", "-i", "-r", win, "-e", "0,%d,%d,%d,%d" % (106, 60, 587, 320))
parts.run("xdotool", "mousemove", str(parts.W - 2), "2")
time.sleep(2)
im = Image.fromarray(parts.still())
if im.getextrema() == ((0, 0),) * 3:
    sys.exit("simple: the screen is black")
im.save(out + "/debian-simple-1x.png", optimize=True)
print("part debian-simple-1x.png", *parts.frame(win), flush=True)
parts.close(files, win)
for p in reversed(parts.running):
    p.terminate()
