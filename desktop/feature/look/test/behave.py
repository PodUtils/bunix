#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""behave.py SHELL [NAME...] : what the taskbar, the menu, the keys and the settings do, in Xvfb with IceWM.

Needs xvfb, icewm, xterm, xdotool, wmctrl, x11-utils and the look in
/usr/share/bunix/look. Run it as a normal user. Each check starts from a clean
home. SHELL is best a build with -fsanitize=address,undefined."""
import os, re, shutil, signal, subprocess, sys, tempfile, time

shell, only = os.path.abspath(sys.argv[1]), sys.argv[2:]
W, H = 1366, 650
display = ":" + os.environ.get("NUMBER", "70")


class Desk:
    def __init__(self, conf="welcome 0\n"):
        self.home = tempfile.mkdtemp(prefix="look-")
        os.makedirs(self.home + "/.config/bunix")
        self.log, self.ran = self.home + "/log", self.home + "/ran"
        open(self.log, "w").close()
        with open(self.home + "/.config/bunix/look.conf", "w") as f:
            f.write(conf + "apps %s/programs\npinned files term\nstart files term write\n" % self.home)
        with open(self.home + "/programs", "w") as f:
            for p in (("files", "Files", "Your folders", "explorer", "echo files >> %s" % self.ran, "pcmanfm", "", "Pcmanfm"), ("term", "Terminal", "Type commands", "cmd", "xterm -class Term -T one", "lxterminal", "", "Term"),
                      ("write", "Writer", "Documents", "word", "echo writer >> %s" % self.ran, "libreoffice-writer", "", "none")):
                f.write("\t".join(p) + "\n")
        self.env = dict(os.environ, DISPLAY=display, HOME=self.home, XDG_CONFIG_HOME=self.home + "/.config", LC_ALL="C.UTF-8", ASAN_OPTIONS="detect_leaks=0:abort_on_error=0:exitcode=99", UBSAN_OPTIONS="halt_on_error=1:exitcode=98", USER="user")
        self.all = []
        self.x = self.go("Xvfb", display, "-screen", "0", "%dx%dx24" % (W, H), "-nolisten", "tcp", "-noreset", "+extension", "RANDR")
        self.until("X", lambda: self.out("xdpyinfo"))
        self.wm = self.go("icewm")
        self.until("icewm", lambda: "window id" in self.out("xprop", "-root", "_NET_SUPPORTING_WM_CHECK"))
        self.sh = self.go(shell, "run", err=open(self.log, "a"))
        self.until("the shell", self.where)
        time.sleep(.6)

    def go(self, *cmd, err=subprocess.DEVNULL):
        p = subprocess.Popen(cmd, env=self.env, cwd=self.home, stdout=subprocess.DEVNULL, stderr=err, start_new_session=True)
        self.all.append(p)
        return p

    def out(self, *cmd):
        return subprocess.run(cmd, env=self.env, capture_output=True, text=True).stdout.strip()

    def until(self, what, test, seconds=12):
        end = time.time() + seconds
        while time.time() < end:
            r = test()
            if r:
                return r
            time.sleep(.1)
        raise AssertionError("not in %d s: %s" % (seconds, what))

    def where(self):
        v = self.out(shell, "where").split()
        return tuple(map(int, v)) if len(v) == 4 else None

    def keys(self, *k):
        self.out("xdotool", "key", *k)
        time.sleep(.35)

    def windows(self):
        return [l.split()[0] for l in self.out("wmctrl", "-l").splitlines() if l.split()[1] != "-1"]

    def term(self, title="one"):
        old = set(self.windows())
        self.go("xterm", "-class", "Term", "-T", title, "-geometry", "60x12")
        w = self.until("a terminal", lambda: next((w for w in self.windows() if w not in old), None))
        time.sleep(.5)
        return w

    def frame(self, w):
        v = dict(l.strip().split(":", 1) for l in self.out("xwininfo", "-id", w).splitlines() if ":" in l)
        x, y, wd, h = (int(v[k]) for k in ("Absolute upper-left X", "Absolute upper-left Y", "Width", "Height"))
        m = re.search(r"= (\d+), (\d+), (\d+), (\d+)", self.out("xprop", "-id", w, "_NET_FRAME_EXTENTS"))
        l, r, t, b = map(int, m.groups()) if m else (0, 0, 0, 0)
        return x - l, y - t, wd + l + r, h + t + b

    def state(self, w):
        return self.out("xprop", "-id", w, "_NET_WM_STATE")

    def pixel(self, x, y):
        return subprocess.run(["import", "-window", "root", "-crop", "1x1+%d+%d" % (x, y), "-depth", "8", "rgb:-"], env=self.env, capture_output=True).stdout.hex()

    def popup(self):
        """Is a popup of the shell in the middle of the screen above the dock?"""
        return self.pixel(W // 2, H - 110) == "f7f7f2" or self.pixel(W // 2, H - 110) == "fbfbf8"

    def click(self, x, y, button=1, n=1):
        self.out("xdotool", "mousemove", str(x), str(y), "click", "--repeat", str(n), "--delay", "90", str(button))
        time.sleep(.4)

    def end(self):
        code = self.sh.poll()
        for p in reversed(self.all):
            try:
                os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for p in self.all:
            p.wait(5)
        log = open(self.log).read()
        shutil.rmtree(self.home, ignore_errors=True)
        assert code is None, "the shell ended with %s: %s" % (code, log[-1500:])
        assert "ERROR" not in log and "runtime error" not in log, log[-1500:]


def menu(d):
    """The Windows key opens and closes the menu; a word and Enter start a program."""
    d.keys("super")
    d.until("the open menu", d.popup, 5)
    d.keys("super")
    d.until("the closed menu", lambda: not d.popup(), 5)
    d.keys("super")
    d.out("xdotool", "type", "wor")
    time.sleep(.3)
    d.keys("Return")
    d.until("Writer", lambda: os.path.exists(d.ran) and "writer" in open(d.ran).read())
    x, y, w, h = d.where()
    d.click(x + w // 2, y + 20)
    d.until("the menu after a click on start", d.popup, 5)
    d.click(30, 600)
    d.until("a click outside closes the menu", lambda: not d.popup(), 5)


def halves(d):
    """Win+arrows, and a window that is dragged to an edge."""
    w = d.term()
    first = d.frame(w)
    d.keys("super+Left")
    x, y, wd, h = d.frame(w)
    assert (x, y) == (0, 0) and abs(wd - W // 2) < 24 and h > 540, ("left", x, y, wd, h)
    d.keys("super+Right")
    x, y, wd, h = d.frame(w)
    assert abs(x - W // 2) < 24 and y == 0, ("right", x, y, wd, h)
    d.keys("super+Down")
    back = d.frame(w)
    assert all(abs(a - b) < 24 for a, b in zip(back, first)), ("back", back, first)
    x, y, wd, h = back
    d.out("xdotool", "mousemove", str(x + wd // 2), str(y + 16), "mousedown", "1")
    for to in (400, 200, 60, 0):
        d.out("xdotool", "mousemove", str(to), "200")
        time.sleep(.15)
    time.sleep(.3)
    d.out("xdotool", "mouseup", "1")
    time.sleep(.8)
    x, y, wd, h = d.frame(w)
    assert (x, y) == (0, 0) and abs(wd - W // 2) < 24 and h > 540, ("dragged", x, y, wd, h)


def filled(d):
    """A filled window does not cover the bar, and the dock becomes a full bar."""
    corner = d.pixel(8, H - 8)
    w = d.term()
    d.keys("super+Up")
    assert "MAXIMIZED_VERT" in d.state(w), d.state(w)
    x, y, wd, h = d.frame(w)
    assert y + h <= d.where()[1] + 1, ("covers the bar", y + h, d.where())
    full = d.pixel(8, H - 8)
    assert full != corner, "the bar is not full"
    d.keys("super+Down")
    assert "MAXIMIZED_VERT" not in d.state(w)
    assert d.pixel(8, H - 8) == corner, "the dock is not back"


def windows(d):
    """A click on a program in the dock minimises it and brings it back; Win+D shows the desktop."""
    w = d.term()
    x, y, wd, h = d.where()
    spot = (x + wd + h + h // 2 - 4, y + 20)
    d.click(*spot)
    assert "HIDDEN" in d.state(w), "not minimised: " + d.state(w)
    d.click(*spot)
    assert "HIDDEN" not in d.state(w), "not back"
    d.keys("super+d")
    d.until("the desktop", lambda: "HIDDEN" in d.state(w) or "= 1" in d.out("xprop", "-root", "_NET_SHOWING_DESKTOP"), 4)


def restart(d):
    """The bar is there again after a restart of the window manager, and after new settings."""
    x, y, w, h = d.where()
    before = d.pixel(x + 4, y + 26)
    d.wm.send_signal(signal.SIGHUP)
    time.sleep(2.5)
    assert d.pixel(x + 4, y + 26) == before, "no bar after a restart of IceWM"
    d.sh.send_signal(signal.SIGHUP)
    time.sleep(2)
    assert d.pixel(x + 4, y + 26) == before, "no bar after new settings"
    win = d.term()
    d.keys("super+Up")
    x, y, wd, h = d.frame(win)
    assert y + h <= d.where()[1] + 1, "the new window manager does not know the bar"


def quiet(d):
    """Nothing happens: the shell does not wake up."""
    time.sleep(1)
    read = lambda: int(re.search(r"^voluntary_ctxt_switches:\s*(\d+)", open("/proc/%d/status" % d.sh.pid).read(), re.M)[1])
    if time.time() % 60 > 48:
        time.sleep(14)
    a = read()
    time.sleep(8)
    assert read() == a, "woke up %d times in 8 s" % (read() - a)


def note_once():
    d = Desk(conf="")
    try:
        assert d.pixel(W // 2, 150) in ("fbfbf8",), "no note: " + d.pixel(W // 2, 150)
        d.click(W // 2 + 260 - 24 - 52, (H - 58 - 330) // 2 + 330 - 41)
        assert "welcome 0" in open(d.home + "/.config/bunix/look.conf").read(), "the choice is not kept"
        d.sh.send_signal(signal.SIGHUP)
        time.sleep(1.5)
        assert d.pixel(W // 2, 150) != "fbfbf8", "the note is there again"
    finally:
        d.end()


def settings(d):
    """A choice in the settings is written and works at once."""
    p = d.go(shell, "settings", "look", err=open(d.log, "a"))
    try:
        w = d.until("the settings", lambda: next(iter(d.windows()), None))
    except AssertionError as e:
        raise AssertionError("%s; exit code %s; %s; %s" % (e, p.poll(), open(d.log).read()[-900:], d.out("wmctrl", "-l")))
    time.sleep(1)
    x, y, wd, h = d.frame(w)
    d.click(x + 650, y + 200)
    time.sleep(2.5)
    assert "dark 1" in open(d.home + "/.config/bunix/look.conf").read(), "dark is not written"
    assert "bunix-dark-96" in open(d.home + "/.config/icewm/theme").read(), "IceWM has another theme"
    r = int(d.pixel(W // 2 - 20, H - 60)[:2], 16)
    assert int(d.pixel(10, 5)[:2], 16) < 90, "the desktop is not dark"
    assert p.poll() is None, "the settings ended"


def pin(d):
    """Right click, "Keep on the taskbar" and back."""
    x, y, w, h = d.where()
    d.click(x + w + 20, y + 20, 3)
    d.keys("Down", "Down")
    d.keys("Return")
    conf = open(d.home + "/.config/bunix/look.conf").read()
    assert re.search(r"^pinned term$", conf, re.M), conf


CHECKS = [menu, halves, filled, windows, restart, quiet, settings, pin]
bad = 0
for check in CHECKS + [note_once]:
    if only and check.__name__ not in only:
        continue
    try:
        if check is note_once:
            check()
        else:
            d = Desk()
            try:
                check(d)
            finally:
                d.end()
        print("ok  ", check.__name__, flush=True)
    except Exception as e:
        bad += 1
        print("FAIL", check.__name__, "%s: %s" % (type(e).__name__, str(e)[:1200]), flush=True)
sys.exit(bad > 0)
