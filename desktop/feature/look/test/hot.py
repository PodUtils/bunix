#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""hot.py COUNT [ROOT] : the libraries and functions that ran most (after count.c).
Names come from the dynamic symbols, so a static function counts for its neighbour."""
import bisect, collections, os, subprocess, sys

name, root = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "/arm"
maps = []
for l in open(name + ".map"):
    p = l.split()
    if len(p) > 5 and p[5].startswith("/"):
        a, b = (int(x, 16) for x in p[0].split("-"))
        maps.append((a, b, int(p[2], 16), p[5]))
maps.sort()
starts = [m[0] for m in maps]
tables = {}


def table(path):
    if path not in tables:
        t = []
        for l in subprocess.run(["aarch64-linux-gnu-readelf", "-W", "--dyn-syms", "-l", path], capture_output=True, text=True).stdout.splitlines():
            p = l.split()
            if len(p) >= 8 and p[3] in ("FUNC", "IFUNC") and p[6] != "UND":
                t.append((int(p[1], 16), p[7].split("@")[0]))
            elif p[:1] == ["LOAD"] and "E" in "".join(p[6:-1]):
                tables[path + " load"] = int(p[2], 16) - int(p[1], 16)
        tables[path] = sorted(t)
    return tables[path]


files, funcs, total = collections.Counter(), collections.Counter(), 0
for l in open(name + ".hot"):
    at, n = l.split()
    at, n = int(at, 16), int(n)
    total += n
    i = bisect.bisect_right(starts, at) - 1
    if i < 0 or at >= maps[i][1]:
        files["?"] += n
        continue
    a, _, off, path = maps[i]
    t = table(path)
    v = at - a + off + tables.get(path + " load", 0)
    k = bisect.bisect_right(t, (v, "~")) - 1
    files[os.path.basename(path)] += n
    funcs[(os.path.basename(path), t[k][1] if k >= 0 else "?")] += n
print("%.1f M in all" % (total / 1e6))
for f, n in files.most_common(12):
    print("%6.1f %5.1f%%  %s" % (n / 1e6, 100 * n / total, f))
print()
for (f, s), n in funcs.most_common(28):
    print("%6.1f %5.1f%%  %s  %s" % (n / 1e6, 100 * n / total, f, s[:80]))
