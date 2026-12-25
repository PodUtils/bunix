#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""icons256.py OUT SYSTEM : each round icon alone, 256 px, for pictures of the page (in look-dev)."""
import os, re, sys
sys.path.insert(0, "/look/src/build")
import icons, programs, tokens

out, system = sys.argv[1:3]
N, A = "/look/native", "/look/assets/_git"
os.makedirs(out, exist_ok=True)
c = tokens.of_system(N + "/tokens.json", "light", system)
c["round"] = 3
dirs = [os.path.join(A, d) for d in programs.SETS["tela"]]
plain = ["%s/%s" % (A, d) for d in programs.SETS["papirus"]]
for l in open(N + "/programs.txt"):
    app, *names = l.split()
    path = programs.find(dirs, [app] + names)
    im = programs.picture(path, 256, c) if path else programs.disc(programs.find(plain, [app] + names), 256, c["sand"])
    im.save("%s/%s-icon-%s.png" % (out, system, app))
mark = re.sub(r"var\([^,]*, *(#\w+)\)", r"\1", open(N + "/mark/mark.svg").read())
icons.draw(icons.round_mark(mark, c["folder-back"]), 256).save("%s/%s-icon-start.png" % (out, system))
p = icons.Papirus(A + "/papirus-icon-theme", c)
for name in ("folder", "user-home", "folder-documents", "folder-download", "folder-pictures", "folder-music", "folder-videos", "user-trash"):
    icons.draw(p.svg(name, 64), 256).save("%s/%s-icon-%s.png" % (out, system, name))
print(len(os.listdir(out)), "icons")
