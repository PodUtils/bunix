#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""The package and the version of files of an image, as a table with tabs.
A pack is a translation of these files: this list says whose code is in it.

usage: sources.py ROOT FILE...

It reads the database of dpkg, apk or pacman below ROOT, and nothing outside
of ROOT. A file that no package has gets a "?", and the exit code is 1."""

import glob
import os
import re
import sys


class Tree:
    def __init__(self, root):
        self.root = os.path.realpath(root)
        self.own = {}           # path below the root -> package, version, source, version of the source

    def has(self, path):
        return os.path.exists(os.path.join(self.root, path))

    def read(self, path):
        """A text file of the image. A link must not lead out of the tree."""
        real = os.path.realpath(os.path.join(self.root, path))
        if os.path.commonpath((real, self.root)) != self.root:
            raise ValueError(f"{path} leads out of {self.root}")
        with open(real, encoding="utf-8", errors="replace") as f:
            return f.read()

    def glob(self, pattern):
        for p in sorted(glob.glob(os.path.join(glob.escape(self.root), pattern))):
            yield os.path.relpath(p, self.root)

    def dpkg(self):
        packages, only = {}, {}
        for block in self.read("var/lib/dpkg/status").split("\n\n"):
            f = dict(x.split(": ", 1) for x in block.split("\n") if re.match(r"[A-Z][\w-]*: ", x))
            if "Package" not in f or not f.get("Status", "installed").endswith("installed") or f.get("Status", "").endswith("not-installed"):
                continue
            name, version = f["Package"], f.get("Version", "?")
            m = re.fullmatch(r"(\S+)(?: \((.+)\))?", f.get("Source", name))
            facts = name, version, m[1], m[2] or version
            packages[f"{name}:{f.get('Architecture', '?')}"] = facts
            only.setdefault(name, []).append(facts)
        moved = {}
        if self.has("var/lib/dpkg/diversions"):
            rows = self.read("var/lib/dpkg/diversions").splitlines()
            moved = {rows[i]: rows[i + 1:i + 3] for i in range(0, len(rows) - 2, 3)}
        for p in self.glob("var/lib/dpkg/info/*.list"):
            key = os.path.basename(p)[:-5]
            facts = packages.get(key) or (only[key][0] if len(only.get(key, ())) == 1 else None)
            if not facts:
                continue
            for path in self.read(p).splitlines():
                to = moved.get(path)
                # The package that made the diversion keeps the old name.
                if to and to[1] != facts[0]:
                    path = to[0]
                self.own[path.lstrip("/")] = facts

    def apk(self, db):
        for block in self.read(db).split("\n\n"):
            rows, at = [(x[0], x[2:]) for x in block.split("\n") if x[1:2] == ":"], ""
            f = dict(rows)
            for k, v in rows:
                if k == "F":
                    at = v
                elif k == "R":
                    self.own[os.path.join(at, v)] = f.get("P", "?"), f.get("V", "?"), f.get("o", f.get("P", "?")), f.get("V", "?")

    def pacman(self):
        for d in self.glob("var/lib/pacman/local/*/desc"):
            part = self.read(d).split("\n")
            f = {k: part[n + 1] for n, k in enumerate(part[:-1]) if k in ("%NAME%", "%VERSION%", "%BASE%")}
            name, version = f.get("%NAME%", "?"), f.get("%VERSION%", "?")
            files = self.read(os.path.join(os.path.dirname(d), "files"))
            for path in files.partition("%FILES%\n")[2].split("\n\n", 1)[0].splitlines():
                self.own[path] = name, version, f.get("%BASE%", name), version

    def owner(self, path):
        """A package can have a file under its name before /usr was merged:
        such a name counts if it is the same file."""
        if path in self.own:
            return self.own[path]
        other = path[4:] if path.startswith("usr/") else "usr/" + path
        if other in self.own and self.has(other) and os.path.samefile(os.path.join(self.root, other), os.path.join(self.root, path)):
            return self.own[other]
        return None


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    t, missing = Tree(sys.argv[1]), 0
    if t.has("var/lib/dpkg/status"):
        t.dpkg()
    for db in ("lib/apk/db/installed", "usr/lib/apk/db/installed"):
        if t.has(db):
            t.apk(db)
    t.pacman()
    print("file\tpackage\tversion\tsource\tsource version")
    for f in sys.argv[2:]:
        path = os.path.relpath(os.path.realpath(f), t.root)
        got = t.owner(path)
        missing += got is None
        print("\t".join((path, *(got or ("?",) * 4))))
    return missing > 0


if __name__ == "__main__":
    sys.exit(main())
