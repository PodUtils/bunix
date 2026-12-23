#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Random programs, as packs, against the reference interpreter.
usage: fuzz.py [-j N] [--runs N] [--flags AOT_FLAGS] HARNESS DIR FIRST LAST
LLVM and UNKERNEL as for aot.py and run.mjs. Each program gets a pack with the
test runtime (it polls at each check: interrupts everywhere) and a normal one,
and two of each with a random part of the basic blocks, as profiles give them.
Each pack runs in lockstep with different seeds: slices of 1 to 20,000 words,
pages that move, vanish and change. A program with a difference stays in DIR."""

import argparse
import json
import os
import random
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
AOT = os.path.join(HERE, "..")


def sh(*a, ok=False):
    r = subprocess.run(a, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    if ok and r.returncode:
        raise RuntimeError(f"{' '.join(a)}: {r.stdout[-2000:]}")
    return r


def cut(src, dst, seed):
    """Keep a random part of the blocks of a profile."""
    r = random.Random(seed)
    with open(src) as f:
        counts = json.load(f)["counts"]
    part, out = r.choice((.5, .8, .95)), {}
    for h, v in counts.items():
        out[h] = [x for k in range(0, len(v), 2) if r.random() < part for x in v[k:k + 2]]
    with open(dst, "w") as f:
        json.dump({"counts": out}, f)


def one(a, seed):
    d = os.path.join(a.dir, str(seed))
    os.makedirs(d, exist_ok=True)
    g = os.path.join(d, "guest")
    sh(sys.executable, os.path.join(HERE, "gen.py"), str(seed), g, ok=True)
    node = ("node", "--experimental-wasm-branch-hinting", os.path.join(AOT, "run.mjs"))
    r = sh("timeout", "60", *node, "--ref", a.harness, g)
    if "[run] status=" not in r.stdout:
        raise RuntimeError(f"program {seed}: the reference did not run: {r.stdout[-2000:]}")
    if r.returncode:
        status = re.search(r"^\[run\] status=(-?\d+) cpu=", r.stdout, re.M)
        if not status or (int(status[1]) & 255) != r.returncode:
            raise RuntimeError(f"reference failed for seed {seed}, exit {r.returncode}: {r.stdout[-2000:]}")
        shutil.rmtree(d)
        return seed, "bad program", [status[0].split(" cpu=")[0]], 0
    words, bad = 0, []
    prof = os.path.join(d, "prof.json")
    sh(*node, "--interp", "--profile", prof, a.harness, g, ok=True)
    kinds = ["--test", ""]
    for n in range(2):
        cut(prof, f"{prof}.{n}", 2 * seed + n)
        kinds += [f"--test --profile {prof}.{n}", f"--profile {prof}.{n}"]
    for n, kind in enumerate(kinds):
        p = os.path.join(d, f"pack{n}")
        sh(sys.executable, os.path.join(AOT, "aot.py"), *a.flags.split(), *kind.split(), "-j1", "-o", p, g, ok=True)
        for s in range(1, a.runs + 1):
            r = sh("timeout", "100", *node, "--pack", p, "--scatter", "--chaos", "--lockstep", str(s), a.harness, g)
            l = [x for x in r.stdout.splitlines() if "lockstep" in x or "rror" in x]
            compared = re.findall(r"^\[lockstep\] \d+ events, ([1-9]\d*) instructions, identical$", r.stdout, re.M)
            if r.returncode or len(compared) != 1:
                bad.append(f"{kind or 'normal'} seed {s} status {r.returncode}: " + "\n    ".join(l[:12]))
            else:
                words += int(compared[0])
    if not bad:
        shutil.rmtree(d)
    return seed, "different" if bad else "same", bad, words


def main():
    p = argparse.ArgumentParser()
    p.add_argument("-j", type=int, default=3)
    p.add_argument("--runs", type=int, default=6)
    p.add_argument("--flags", default="")
    for n in ("harness", "dir"):
        p.add_argument(n)
    p.add_argument("first", type=int)
    p.add_argument("last", type=int)
    a = p.parse_args()
    if a.first > a.last or a.runs < 1 or a.j < 1:
        p.error("supply an inclusive seed range and positive runs and jobs")
    n, words = {}, 0
    with ThreadPoolExecutor(a.j) as pool:
        for seed, what, info, w in pool.map(lambda s: one(a, s), range(a.first, a.last + 1)):
            n[what] = n.get(what, 0) + 1
            words += w
            if what != "same":
                print(f"program {seed}: {what}", *info, sep="\n  ", flush=True)
    print(n, f"{words} instructions compared")
    if sum(n.values()) != a.last - a.first + 1 or not words or n.get("bad program", 0) * 5 > sum(n.values()):
        sys.exit("too few programs were compared")
    sys.exit(bool(n.get("different")))


main()
