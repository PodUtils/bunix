#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""A build changes only pack.wasm in its output directory, and a build that
fails keeps the old pack.
usage: build.py ELF"""

import os
import subprocess
import sys
import tempfile

AOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../aot.py")


def build(out, *more):
    return subprocess.run([sys.executable, AOT, "-o", out, *more, sys.argv[1]], stdout=subprocess.PIPE, stderr=subprocess.STDOUT).returncode


def read(f):
    with open(f, "rb") as fh:
        return fh.read()


with tempfile.TemporaryDirectory() as d:
    note, pack = os.path.join(d, "note"), os.path.join(d, "pack.wasm")
    with open(note, "w") as f:
        f.write("mine")
    assert build(d) == 0
    assert sorted(os.listdir(d)) == ["note", "pack.wasm"], os.listdir(d)
    old = read(pack)
    assert build(d) == 0 and read(pack) == old, "two builds of one input differ"
    bad = os.path.join(d, "bin")
    os.mkdir(bad)
    for t in ("clang", "llc", "llvm-link", "opt"):
        os.symlink("/bin/true" if t == "clang" else "/bin/false", os.path.join(bad, t))
    assert build(d, "--llvm", bad) != 0
    assert sorted(os.listdir(d)) == ["bin", "note", "pack.wasm"] and read(pack) == old and read(note) == b"mine"
print("all right")
