#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""The package and the version of files of an image, as a table with tabs.
A pack is a translation of these files: this list says whose code is in it.

usage: sources.py ROOT FILE...

It reads the database of dpkg, apk or pacman below ROOT. A file that no
package has gets a "?", and the exit code is 1."""

import glob
import os
import sys


def dpkg(root, own):
    ver, src, name = {}, {}, None
    with open(root + "/var/lib/dpkg/status", encoding="utf-8", errors="replace") as f:
        for line in f:
            key, _, value = line.rstrip("\n").partition(": ")
            if key == "Package":
                name = value
            elif key == "Version":
                ver[name] = value
            elif key == "Source":
                src[name] = value
    for path in glob.glob(root + "/var/lib/dpkg/info/*.list"):
        p = os.path.basename(path)[:-5].split(":")[0]
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                own[line.strip().lstrip("/")] = p, ver.get(p, "?"), src.get(p, p)


def apk(root, own):
    for db in ("/lib/apk/db/installed", "/usr/lib/apk/db/installed"):
        if not os.path.exists(root + db):
            continue
        with open(root + db, encoding="utf-8", errors="replace") as f:
            for block in f.read().split("\n\n"):
                rows = [(x[0], x[2:]) for x in block.split("\n") if x[1:2] == ":"]
                one, at = dict(rows), ""
                for k, v in rows:
                    if k == "F":
                        at = v
                    elif k == "R":
                        own[f"{at}/{v}"] = one.get("P", "?"), one.get("V", "?"), one.get("o", one.get("P", "?"))


def pacman(root, own):
    for d in glob.glob(root + "/var/lib/pacman/local/*/"):
        with open(d + "desc", encoding="utf-8", errors="replace") as f:
            part = f.read().split("\n")
        one = {k: part[n + 1] for n, k in enumerate(part) if k in ("%NAME%", "%VERSION%", "%BASE%")}
        name = one.get("%NAME%", "?")
        with open(d + "files", encoding="utf-8", errors="replace") as f:
            for line in f:
                own[line.strip()] = name, one.get("%VERSION%", "?"), one.get("%BASE%", name)


def names(path):
    """The names that a package can have for it: /usr was merged later."""
    yield path
    for d in ("bin", "sbin", "lib"):
        if path.startswith(f"usr/{d}/"):
            yield path[4:]
        elif path.startswith(d + "/"):
            yield "usr/" + path


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    root, own, missing = sys.argv[1].rstrip("/"), {}, 0
    if os.path.exists(root + "/var/lib/dpkg/status"):
        dpkg(root, own)
    apk(root, own)
    pacman(root, own)
    print("file\tpackage\tversion\tsource package")
    for f in sys.argv[2:]:
        path = os.path.relpath(f, root)
        got = next((own[n] for n in names(path) if n in own), None)
        missing += got is None
        print("\t".join((path, *(got or ("?", "?", "?")))))
    return missing > 0


if __name__ == "__main__":
    sys.exit(main())
