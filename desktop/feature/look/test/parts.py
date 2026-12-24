#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""parts.py SYSTEM MODE OUT [NAME...] : true screenshots of the desktop, and its parts alone.

It runs in the container of Dockerfile.apps as a normal user, with the look
installed (see parts.sh). Each part is photographed on a white and on a black
wallpaper; the difference of the two tells the colour and the transparency of
each pixel, so soft shadows and round corners stay as they are. The programs
are the real ones. parts.json tells the place of each part on the screen.
With NAMEs only these programs are photographed."""
import json, os, shutil, subprocess, sys, time
import numpy as np
from PIL import Image

W, H, DISPLAY = 1600, 1000, os.environ.get("NUMBER", "80")
CLOCK = "2026-12-23 10:24:00"
system, mode, out = sys.argv[1:4]
only = sys.argv[4:]
home = "/home/user"
data = os.path.dirname(os.path.abspath(__file__)) + "/data"
env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": home, "USER": "user", "LOGNAME": "user", "LANG": "en_US.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC", "DISPLAY": ":" + DISPLAY, "NO_AT_BRIDGE": "1",
       "GTK_A11Y": "none", "GTK_OVERLAY_SCROLLING": "0", "XDG_RUNTIME_DIR": "/tmp/run-user", "XDG_CURRENT_DESKTOP": "ICEWM", "SHELL": "/bin/bash", "SAL_USE_VCLPLUGIN": "gtk3", "QT_QPA_PLATFORMTHEME": "gtk3",
       # The kernel of the test machines ends Firefox when it sets its filters. Only here: it shows our own page.
       "MOZ_DISABLE_CONTENT_SANDBOX": "1", "MOZ_DISABLE_RDD_SANDBOX": "1", "MOZ_DISABLE_SOCKET_PROCESS_SANDBOX": "1", "MOZ_DISABLE_UTILITY_SANDBOX": "1", "MOZ_DISABLE_GMP_SANDBOX": "1",
       "MOZ_CRASHREPORTER_DISABLE": "1", "MOZ_ENABLE_WAYLAND": "0", "LIBGL_ALWAYS_SOFTWARE": "1"}
running = []
# Only Debian has run with this desktop. The others are Debian programs with the facts, the colours and the wallpaper of that system.
note = {} if system == "debian" else {"preview": True}


def run(*cmd, **kw):
    return subprocess.run(cmd, env=env, capture_output=True, text=True, **kw).stdout.strip()


def start(*cmd, clock=False):
    cmd = ["faketime", "-f", CLOCK, *cmd] if clock else list(cmd)
    p = subprocess.Popen(cmd, env=env, cwd=home, stdout=subprocess.DEVNULL, stderr=open("/tmp/parts.log", "a"), start_new_session=True)
    running.append(p)
    return p


def until(what, test, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        r = test()
        if r:
            return r
        time.sleep(.3)
    raise TimeoutError(what)


def shot():
    raw = subprocess.run(["import", "-window", "root", "-depth", "8", "rgb:-"], env=env, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(H, W, 3)


def still(least=.8):
    """A picture of the screen when nothing moves any more."""
    last = shot()
    for _ in range(40):
        time.sleep(least)
        now = shot()
        if np.array_equal(last, now):
            break
        last = now
    return now


# --- the shell and its wallpaper ------------------------------------------------
def look(**values):
    """New settings for the shell; it starts again in its place."""
    conf = {"dark": int(mode == "dark"), "user": "user", "welcome": 0, **values}
    with open(home + "/.config/bunix/look.conf", "w") as f:
        f.writelines("%s %s\n" % v for v in conf.items())
    run("pkill", "-HUP", "-x", "web-desktop-she")
    time.sleep(1.2)


def on_both(scene):
    """scene() returns a picture; here on white and on black. -> RGBA"""
    pair = []
    for ground in ("white", "black"):
        look(wallpaper="/tmp/%s.bwa" % ground)
        pair.append(scene().astype(np.float32))
    white, black = pair
    # What the two grounds are on the screen, at a place where nothing is.
    light, dark = white[8, W // 2].max(), black[8, W // 2].min()
    alpha = np.clip(1 - (white - black).max(axis=2) / (light - dark), 0, 1)
    alpha[alpha < .012] = 0
    colour = np.where(alpha[..., None] > 0, (black - (1 - alpha[..., None]) * dark) / np.maximum(alpha, .004)[..., None], 0)
    return np.dstack([np.clip(colour, 0, 255), alpha * 255]).round().astype(np.uint8)


parts = []


def keep(name, rgba, box, what):
    """Cut the part in the box to its true edges and write it."""
    x, y, w, h = box
    cut = rgba[max(y, 0):y + h, max(x, 0):x + w]
    ys, xs = np.nonzero(cut[..., 3] > 0)
    if not len(ys):
        raise ValueError("nothing to see in " + name)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    file = "%s-%s-%s.png" % (system, mode, name)
    Image.fromarray(cut[y0:y1, x0:x1]).save("%s/%s" % (out, file), optimize=True)
    parts[:] = [p for p in parts if p["name"] != name] + [{"file": file, "name": name, "what": what, "system": system, "theme": mode, **note, "x": int(max(x, 0) + x0), "y": int(max(y, 0) + y0), "w": int(x1 - x0), "h": int(y1 - y0)}]
    print("part", name, parts[-1]["x"], parts[-1]["y"], parts[-1]["w"], parts[-1]["h"], flush=True)


def whole(name, rgb, what):
    im = Image.fromarray(rgb)
    base = "%s-%s-%s" % (system, mode, name)
    im.save("%s/%s.png" % (out, base), optimize=True)
    im.save("%s/%s.webp" % (out, base), quality=90, method=6)
    small = im.resize((W // 2, H // 2), Image.LANCZOS)
    small.save("%s/%s-800.png" % (out, base), optimize=True)
    small.save("%s/%s-800.webp" % (out, base), quality=90, method=6)
    parts[:] = [p for p in parts if p["name"] != name] + [{"file": base + ".png", "name": name, "what": what, "system": system, "theme": mode, **note, "x": 0, "y": 0, "w": W, "h": H}]
    print("whole", name, flush=True)


# --- the programs ----------------------------------------------------------------
def windows():
    """{id: (class, title)} of all windows with a frame."""
    r = {}
    for l in run("wmctrl", "-lx").splitlines():
        p = l.split(None, 4)
        if len(p) > 3 and p[1] != "-1":
            r[p[0]] = (p[2].lower(), p[4] if len(p) > 4 else "")
    return r


def frame(win):
    """x, y, w, h with the frame that the window manager puts around it"""
    v = dict(l.strip().split(":", 1) for l in run("xwininfo", "-id", win).splitlines() if ":" in l)
    x, y, w, h = (int(v[k]) for k in ("Absolute upper-left X", "Absolute upper-left Y", "Width", "Height"))
    left, right, top, foot = map(int, run("xprop", "-id", win, "_NET_FRAME_EXTENTS").split("=")[1].split(","))
    return x - left, y - top, w + left + right, h + top + foot


TERMINAL = ["lxterminal", "--title=Terminal", "--geometry=84x22", "-e"]
PROGRAMS = {
    # name: (window class, command, place, seconds until it is ready, after the start, what it is)
    "files": ("thunar", ["thunar", home], (250, 70, 860, 540), 3, None, "the file manager"),
    "terminal": ("lxterminal", TERMINAL + ["bash --rcfile %s/.rc-facts" % home], (560, 330, 800, 480), 3, None, "the terminal with a true short session"),
    "commander": ("lxterminal", TERMINAL + ["bash --rcfile %s/.rc-mc" % home], (430, 200, 860, 520), 4, None, "the terminal with Midnight Commander, a file manager in text"),
    "firefox": ("firefox", ["firefox-esr", "--no-remote", "--new-window", "http://garden.example/"], (230, 60, 1080, 740), 14, None, "Firefox with a page of our own"),
    "writer": ("libreoffice-writer", ["soffice", "--norestore", "--nologo", "--writer", home + "/Documents/Letter to the school.odt"], (330, 90, 900, 640), 14, None, "LibreOffice Writer with a letter"),
    "calc": ("libreoffice-calc", ["soffice", "--norestore", "--nologo", "--calc", home + "/Documents/Budget 2027.ods"], (330, 90, 900, 640), 12, None, "LibreOffice Calc with a table"),
    "gimp": ("gimp", ["gimp", "--no-splash", home + "/Pictures/valley.png"], (180, 40, 1220, 780), 30, None, "GIMP with a picture of our own"),
    "vlc": ("vlc", ["vlc", "--no-qt-privacy-ask", "--no-audio", "--no-qt-icon-change", "--no-video-title-show", "--no-qt-updates-notif", home + "/Videos/valley.mp4"], (380, 120, 860, 600), 4, "space", "VLC with a film of our own"),
    "editor": ("geany", ["geany", "-i", home + "/Projects/hello.py"], (330, 90, 940, 620), 5, None, "the editor with a small Python program"),
    "notes": ("mousepad", ["mousepad", home + "/notes.txt"], (520, 180, 620, 420), 4, None, "the text editor"),
}


def open_program(name, place=None):
    cls, cmd, box, wait, after, _ = PROGRAMS[name]
    before = set(windows())
    p = start("dbus-run-session", "--", *cmd)

    def fresh():
        new = [w for w, (c, _) in windows().items() if w not in before and cls in c]
        return new[-1] if new else None
    win = until(name, fresh, 90)
    time.sleep(wait)
    win = fresh() or win
    x, y, w, h = place or box
    run("wmctrl", "-i", "-r", win, "-b", "remove,maximized_vert,maximized_horz")
    run("wmctrl", "-i", "-r", win, "-e", "0,%d,%d,%d,%d" % (x, y, w, h))
    run("wmctrl", "-i", "-a", win)
    if after:  # a key, for example to stop a film
        run("xdotool", "key", after)
    run("xdotool", "mousemove", str(W - 2), "300")
    time.sleep(1.5)
    return p, win


def close(p, win):
    run("wmctrl", "-i", "-c", win)
    time.sleep(1)
    try:
        os.killpg(p.pid, 15)
    except ProcessLookupError:
        pass
    time.sleep(1)


def menu(fn):
    """The start menu open, and closed again after fn()."""
    run("pkill", "-USR1", "-x", "web-desktop-she")
    time.sleep(.8)
    r = fn()
    run("xdotool", "key", "Escape")
    time.sleep(.4)
    return r


def main():
    os.makedirs(out, exist_ok=True)
    old = "%s/%s-%s.json" % (out, system, mode)
    if os.path.exists(old):
        parts.extend(json.load(open(old)))
    x = start("Xvfb", ":" + DISPLAY, "-screen", "0", "%dx%dx24" % (W, H), "-nolisten", "tcp", "-noreset")
    until("Xvfb", lambda: run("xdpyinfo"))
    start("icewm")
    time.sleep(1.5)
    start("web-desktop-shell", "run", clock=True)
    time.sleep(1.5)
    real = {}
    try:
        if not only or "desktop" in only:
            whole("desktop", still(), "the desktop, nothing open")
            whole("menu-open", menu(still), "the desktop with the start menu")
            wall = "/usr/share/bunix/look/wall-%s.png" % mode
            shutil.copy(wall, "%s/%s-%s-wallpaper.png" % (out, system, mode))
            im = Image.open(wall).convert("RGB")
            im.save("%s/%s-%s-wallpaper.webp" % (out, system, mode), quality=92, method=6)
            parts.append({"file": "%s-%s-wallpaper.png" % (system, mode), "name": "wallpaper", "what": "the wallpaper alone", "system": system, "theme": mode, **note, "x": 0, "y": 0, "w": W, "h": H})
            rgba = on_both(still)
            keep("icons", rgba, (0, 0, 200, 700), "the icons of the desktop")
            keep("dock", rgba, (400, H - 70, 800, 70), "the dock")
            keep("clock", rgba, (1300, H - 70, 300, 70), "the small island with sound and clock")
            rgba = on_both(lambda: menu(still))
            keep("menu", rgba, (300, 100, 1000, H - 70 - 100), "the start menu with its shadow")
            rgba[rgba[..., 3] < 200] = 0
            keep("menu-plain", rgba, (300, 100, 1000, H - 70 - 100), "the start menu without its shadow")
            look()
        for name in PROGRAMS:
            if only and name not in only:
                continue
            try:
                p, win = open_program(name)
                rgba = on_both(still)
                f = frame(win)
                keep("window-" + name, rgba, f, PROGRAMS[name][5])
                if name in ("files", "terminal"):
                    keep("dock-" + name, rgba, (400, H - 70, 800, 70), "the dock while this program is open")
                look()
                close(p, win)
            except Exception as e:  # one program that fails must not stop the others
                print("FAILED", name, repr(e), flush=True)
                look()
                for w in windows():
                    run("wmctrl", "-i", "-c", w)
        if not only or "text" in only:
            p, win = open_program("terminal")
            run("wmctrl", "-i", "-r", win, "-b", "add,fullscreen")
            time.sleep(1.5)
            whole("text", still(), "the system without a desktop: only text")
            close(p, win)
        if not only or "scenes" in only:
            a = open_program("files", (170, 60, 880, 560))
            b = open_program("terminal", (640, 330, 800, 480))
            whole("files-terminal", still(), "file manager and terminal")
            try:
                c = open_program("firefox", (470, 40, 1000, 700))
            except TimeoutError:  # not on each test machine
                c = open_program("writer", (470, 30, 960, 700))
            run("wmctrl", "-i", "-a", b[1])
            time.sleep(1)
            whole("three-windows", still(), "file manager, a third program and terminal")
            for o in (c, b, a):
                close(*o)
            p, win = open_program("files")
            run("wmctrl", "-i", "-r", win, "-b", "add,maximized_vert,maximized_horz")
            time.sleep(1.5)
            whole("filled", still(), "a window that fills the screen: the dock is a full bar")
            close(p, win)
    finally:
        with open(old, "w") as f:
            json.dump(parts, f, indent=1)
        for p in reversed(running):
            try:
                os.killpg(p.pid, 15)
            except ProcessLookupError:
                pass
        x.wait(5)


if __name__ == "__main__":
    main()
