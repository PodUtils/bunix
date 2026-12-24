#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""make.py OUT : all pictures, themes and settings of the look.

Environment: TOKENS (design/tokens.json), MARK and HEM (directories of the
design), PAPIRUS and LUCIDE (checkouts), SYSTEM (debian, ubuntu, arch or alpine), MORE (more wallpapers,
JPEG), FONTS (an-400.ttf, an-600.ttf), PROGRAMS (lines: an id and the names of
its icon), ICONS (the directory with the checkouts of all sets), OWN (icons
from the packages of the programs), CSS (default gtk.css beside this file)."""
import os, re, shutil, subprocess, sys, tempfile
import frame, gtkicons, icons, layers, programs, tokens

here, out, env = os.path.dirname(os.path.abspath(__file__)), sys.argv[1], os.environ
share = out + "/usr/share/bunix/look"
system = env.get("SYSTEM", "debian")
work = tempfile.mkdtemp()
FONT = "Atkinson Hyperlegible Next"
DPIS = {96: 3, 120: 4, 144: 5}
if env.get("DOUBLE"):  # sharp pictures for large screens and for photographs of the desktop
    DPIS[192] = 5


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


def shell_conf(c, mode):
    values = {"dark": int(mode == "dark"), "bar": c["bar"], "bar_line": c["line"], "bar_text": c["ink"], "bar_dim": c["soft"], "bar_hover": c["bar-hover"],
              "bar_press": c["bar-press"], "bar_mark": c["weft"], "hover": c["hover"], "press": c["press"], "menu": c["raised"], "menu_line": c["line"], "field": c["ground"] if mode == "dark" else c["field"], "side": c["field"],
              "text": c["ink"], "dim": c["soft"], "accent": c["go"], "on_accent": c["go-ink"], "danger": c["bad"], "regular": "/usr/share/fonts/truetype/bunix/an-400.ttf",
              "bold": "/usr/share/fonts/truetype/bunix/an-600.ttf", "pack": "/usr/share/bunix/look/%s/icons" % mode, "wallpaper": "/usr/share/bunix/look/wall/%s-%s.bwa" % (system, mode)}
    return "# SPDX-License-Identifier: 0BSD\n" + "".join("%s %s\n" % v for v in values.items())


def terminal_conf(t):
    values = {"fontname": "JetBrains Mono 11", "bgcolor": t["background"], "fgcolor": t["foreground"], "hidemenubar": "true", "hidescrollbar": "true", "scrollback": 5000,
              "boldbright": "false", "cursorblinks": "false", "audiblebell": "false", "color_preset": "Custom"}
    values.update(("palette_color_%d" % i, c) for i, c in enumerate(t["colors"]))
    return "[general]\n" + "".join("%s=%s\n" % v for v in values.items())


table = {l.split()[0]: l.split()[1:] for l in open(env["PROGRAMS"]) if l.strip()}
for mode in ("light", "dark"):
    c = tokens.of_system(env["TOKENS"], mode, system)
    c["round"], c["edge"] = 3, c["line"]
    papirus = icons.Papirus(env["PAPIRUS"], c)
    mark = open(env["MARK"] + "/mark.svg").read()
    mark = re.sub(r"var\(--warp[^)]*\)", "#" + c["warp"], re.sub(r"var\(--weft[^)]*\)", "#" + c["weft"], mark))
    os.makedirs("%s/%s" % (share, mode), exist_ok=True)
    for dpi, hem in DPIS.items():
        icons.pack("%s/%s/icons-%d.bico" % (share, mode, dpi), papirus, env["LUCIDE"], mark, "%s/hem-%s-%d.png" % (env["HEM"], mode, hem), dpi)
        frame.make("%s/usr/share/icewm/themes/bunix-%s-%d" % (out, mode, dpi), c, dpi, FONT)
        frame.make("%s/usr/share/icewm/themes/bunix-%s-round-%d" % (out, mode, dpi), c, dpi, FONT, True)
    write("%s/%s/shell.conf" % (share, mode), shell_conf(c, mode))
    write("%s/%s/lxterminal.conf" % (share, mode), terminal_conf(c["terminal"]))
    print("gtk icons %s: %d" % (mode, gtkicons.make("%s/usr/share/icons/bunix-%s" % (out, mode), papirus, env.get("ADWAITA", "/usr/share/icons/Adwaita"), c, mode, bool(env.get("DOUBLE")),
                                                              programs.painters(env["ICONS"], table, env["OWN"], tokens.of_system(env["TOKENS"], "light", system)))))
    css = open(env.get("CSS", here + "/gtk.css")).read()
    write("%s/usr/share/themes/bunix-%s/gtk-3.0/gtk.css" % (out, mode), re.sub(r"\$([a-z-]+)", lambda m: "#" + c[m[1]], css))
    write("%s/usr/share/themes/bunix-%s/index.theme" % (out, mode), "[Desktop Entry]\nType=X-GNOME-Metatheme\nName=bunix-%s\n\n[X-GNOME-Metatheme]\nGtkTheme=bunix-%s\n" % (mode, mode))
    os.makedirs(share + "/wall", exist_ok=True)
    picture = "%s/%s-%s.png" % (work, system, mode)
    layers.main(system, mode, picture, 1920, 1200)
    subprocess.run([sys.executable, here + "/wall.py", picture, "%s/wall/%s-%s.bwa" % (share, system, mode), mode], check=True)
os.makedirs(out + "/usr/share/fonts/truetype/bunix", exist_ok=True)
for f in ("an-400.ttf", "an-600.ttf", "OFL.txt"):
    shutil.copy(env["FONTS"] + "/" + f, out + "/usr/share/fonts/truetype/bunix/")
programs.make(share + "/programs", env["ICONS"], table, env["OWN"], tokens.of_system(env["TOKENS"], "light", system), DPIS)
more = sorted(f for f in os.listdir(env["MORE"]) if f.endswith(".jpg")) if env.get("MORE") else []
icons.thumbs(share + "/walls.bico", [("system", "%s/%s-light.png" % (work, system))] + [(f[:-4], env["MORE"] + "/" + f) for f in more])
