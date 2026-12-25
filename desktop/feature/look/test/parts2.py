#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""parts2.py SYSTEM MODE SCALE OUT NAME... : the parts of a small desktop, 800x500 logical, for the page.

SCALE 1 or 2: with 2 each program draws itself with twice the pixels; nothing
is made larger afterwards. The names are the keys of WINDOWS, and "desktop".
The list SYSTEM-MODE-SCALEx.json has the places in logical pixels."""
import json, os, sys, time
sys.argv, argv = sys.argv[:1] + [sys.argv[1], sys.argv[2], sys.argv[4]], sys.argv
import parts
from PIL import Image

system, mode, scale, out, names = argv[1], argv[2], int(argv[3]), argv[4], argv[5:]
parts.W, parts.H = 800 * scale, 500 * scale
dpi = 96 * scale
home = parts.home
parts.env.update({"DISPLAY": ":%d" % (84 + scale), "XCURSOR_SIZE": str(24 * scale), "GSETTINGS_BACKEND": "keyfile"})
if "podos" not in os.uname().release:  # a normal kernel: Firefox keeps its filters
    for k in [k for k in parts.env if k.startswith("MOZ_DISABLE_")]:
        parts.env.pop(k)
if scale == 2:  # for programs that do not ask the shell for the settings of the screen
    parts.env.update({"QT_SCALE_FACTOR": "2", "QT_FONT_DPI": "96"})
TERM = ["lxterminal", "--title=Terminal", "--geometry=42x9", "-e", "bash --rcfile %s/.rc-short" % home]
WINDOWS = {
    # name: (window class, command, x, y, w, h, seconds, keys after the start, what)
    "files": ("pcmanfm", ["pcmanfm", home], 96, 28, 587, 307, 3, [], "the file manager"),
    "terminal": ("lxterminal", TERM, 40, 262, 404, 232, 3, [], "the terminal with a true session"),
    "writer": ("libreoffice-writer", ["soffice", "--norestore", "--nologo", "--writer", home + "/Letter.odt"], 180, 182, 612, 252, 12, ["ctrl+F5"], "LibreOffice Writer with a letter"),
    "firefox": ("firefox", ["firefox-esr", "--no-remote", "--profile", home + "/.mozilla/firefox/look.default", "https://garden.example/small.html"], 284, 104, 508, 326, 15, [], "Firefox with a page of our own"),
    "editor": ("l3afpad", ["l3afpad", home + "/Projects/hello.py"], 350, 140, 438, 280, 3, [], "the editor with a small Python program"),
    "viewer": ("ristretto", ["ristretto", home + "/Pictures/valley.png"], 430, 60, 340, 240, 4, [], "the picture viewer"),
    "player": ("vlc", ["vlc", "--no-qt-privacy-ask", "--no-audio", "--no-qt-icon-change", "--no-video-title-show", "--qt-minimal-view", home + "/Videos/valley.mp4"], 420, 180, 340, 230, 4, ["space"], "VLC with a film"),
    "calc": ("libreoffice-calc", ["soffice", "--norestore", "--nologo", "--calc", home + "/.budget.ods"], 350, 120, 420, 300, 12, [], "LibreOffice Calc with a table"),
}


def look(**values):
    conf = {"dark": int(mode == "dark"), "welcome": 0, **values}
    with open(home + "/.config/bunix/look.conf", "w") as f:
        f.writelines("%s %s\n" % v for v in conf.items())
    parts.run("pkill", "-HUP", "-x", "web-desktop-she")
    time.sleep(1.4)


parts.look = look
# The names under which the programs are known to the accessibility bus.
APPS = {"files": "pcmanfm", "terminal": "lxterminal", "writer": "soffice", "firefox": "firefox", "editor": "l3afpad", "viewer": "ristretto", "player": "vlc", "calc": "soffice"}
if os.environ.get("SHAPES"):
    parts.env.pop("NO_AT_BRIDGE"), parts.env.pop("GTK_A11Y")
    parts.env.update({"GNOME_ACCESSIBILITY": "1", "SAL_ACCESSIBILITY_ENABLED": "1", "QT_LINUX_ACCESSIBILITY_ALWAYS_ON": "1"})
found = []


def keep(name, rgba, box, what):
    """Only what is opaque: no shadow. The smooth edge of round forms stays."""
    x, y, w, h = box
    cut = rgba[y:y + h, x:x + w].copy()
    cut[cut[..., 3] < 90] = 0
    ys, xs = parts.np.nonzero(cut[..., 3])
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    file = "%s-%s-%dx-%s.png" % (system, mode, scale, name)
    Image.fromarray(cut[y0:y1, x0:x1]).save("%s/%s" % (out, file), optimize=True)
    found[:] = [f for f in found if f["name"] != name] + [{"file": file, "name": name, "what": what, "system": system, "theme": mode, "scale": scale,
                "x": (x + int(x0)) / scale, "y": (y + int(y0)) / scale, "w": int(x1 - x0) / scale, "h": int(y1 - y0) / scale}]
    print("part", file, found[-1]["x"], found[-1]["y"], found[-1]["w"], found[-1]["h"], flush=True)


def main():
    listing = "%s/%s-%s-%dx.json" % (out, system, mode, scale)
    if os.path.exists(listing):
        found.extend(json.load(open(listing)))
    x = parts.start("Xvfb", parts.env["DISPLAY"], "-screen", "0", "%dx%dx24" % (parts.W, parts.H), "-nolisten", "tcp", "-noreset")
    parts.until("Xvfb", lambda: parts.run("xdpyinfo"))
    parts.run("xrdb", "-nocpp", "-merge", input="Xft.dpi: %d\nXcursor.size: %d\n" % (dpi, 24 * scale))
    parts.start("icewm")
    time.sleep(1.5)
    parts.start("web-desktop-shell", "run", clock=True)
    time.sleep(2)
    W, H = parts.W, parts.H
    try:
        if "desktop" in names:
            wall = "/usr/share/bunix/look/wall-%s-%dx.png" % (mode, scale)
            file = "%s-%s-%dx-wallpaper.png" % (system, mode, scale)
            Image.open(wall).save("%s/%s" % (out, file), optimize=True)
            found[:] = [f for f in found if f["name"] != "wallpaper"] + [{"file": file, "name": "wallpaper", "what": "the wallpaper alone", "system": system, "theme": mode, "scale": scale, "x": 0, "y": 0, "w": 800, "h": 500}]
            look()
            Image.fromarray(parts.still()).save("%s/%s-%s-%dx-whole.png" % (out, system, mode, scale), optimize=True)
            rgba = parts.on_both(parts.still)
            keep("icons", rgba, (0, 0, 130 * scale, 400 * scale), "the icons of the desktop")
            keep("dock", rgba, (200 * scale, H - 70 * scale, 400 * scale, 70 * scale), "the dock")
            keep("clock", rgba, (600 * scale, H - 70 * scale, 200 * scale, 70 * scale), "the small island with sound and clock")
        for name in names:
            if name not in WINDOWS:
                continue
            cls, cmd, *box, wait, keys, what = WINDOWS[name]
            try:
                # Away from the dock, which would cover it; the list has the place of the order.
                bx, by, bw, bh = box
                away = min(by, 440 - (bh or 230)) * scale
                before = set(parts.windows())
                p = parts.start("dbus-run-session", "--", *cmd, clock=name == "terminal")  # its date is that of the bar
                win = parts.until(name, lambda: next((w for w, (k, _) in parts.windows().items() if w not in before and cls in k), None), 90)
                time.sleep(wait)
                win = [w for w, (k, _) in parts.windows().items() if w not in before and cls in k][-1]
                parts.run("wmctrl", "-i", "-r", win, "-b", "remove,maximized_vert,maximized_horz")
                time.sleep(.5)
                if bw:  # without a size the program keeps its own
                    # The size with its frame. A slow program follows late, so ask again until it is near, and only then correct the rest.
                    ask = [bw * scale, bh * scale]
                    for _ in range(12):
                        parts.run("wmctrl", "-i", "-r", win, "-e", "0,-1,-1,%d,%d" % tuple(ask))
                        time.sleep(.8)
                        off = bw * scale - parts.frame(win)[2], bh * scale - parts.frame(win)[3]
                        if off == (0, 0):
                            break
                        if max(map(abs, off)) < 60 * scale:
                            ask = [max(200, n + d) for n, d in zip(ask, off)]
                parts.run("xdotool", "windowmove", win, str(bx * scale), str(away))
                parts.run("wmctrl", "-i", "-a", win)
                parts.run("xdotool", "mousemove", str(W - 2), "2")
                time.sleep(1)
                for k in keys:
                    parts.run("xdotool", "key", k)
                time.sleep(1.5)
                keep(name, parts.on_both(parts.still), parts.frame(win), what)
                if os.environ.get("SHAPES"):
                    print(parts.run("python3", os.path.dirname(os.path.abspath(__file__)) + "/shapes.py", APPS[name], *map(str, parts.frame(win)), str(scale), "%s/%s.shapes.json" % (out, name)), flush=True)
                found[-1].update(x=bx, y=by)
                look()
                parts.close(p, win)
            except Exception as e:
                print("FAILED", name, repr(e), flush=True)
    finally:
        with open(listing, "w") as f:
            json.dump(found, f, indent=1)
        for p in reversed(parts.running):
            try:
                os.killpg(p.pid, 15)
            except ProcessLookupError:
                pass
        x.wait(5)


main()
