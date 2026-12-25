#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Compare the base pack with the same site plus one Firefox pack."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
from statistics import median
import subprocess


def manifest(site):
    info = json.loads((site / "site.json").read_bytes())
    digest = info["release"]
    if not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("invalid release digest")
    raw = (site / "c" / digest / "release.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("release manifest differs from its digest")
    return json.loads(raw), info["build"]


def check_sites(base, extra):
    old, old_build = manifest(base)
    new, new_build = manifest(extra)
    before = old["systems"][old["system"]]["packs"]
    after = new["systems"][new["system"]]["packs"]
    if not before or len(after) != len(before) + 1 or after[:-1] != before:
        raise ValueError("append one candidate after the base packs")
    digest = after.pop()
    if not re.fullmatch(r"[a-f0-9]{64}", digest) or digest in old["parts"]:
        raise ValueError("candidate already present or has an invalid digest")
    part = new["parts"].pop(digest)
    if part["role"] != "pack" or len(part["files"]) != 1 or not 0 < part["bytes"] <= 40000000:
        raise ValueError("the candidate must be one pack of at most 40 MB")
    name = part["files"][0]
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+\.wasm", name):
        raise ValueError("invalid candidate file name")
    raw = (extra / "c" / digest / name).read_bytes()
    if len(raw) != part["bytes"] or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("candidate size or digest differs")
    if old != new or (base / "config.json").read_bytes() != (extra / "config.json").read_bytes():
        raise ValueError("the releases or site settings differ beyond the candidate pack")
    # The page build ID includes the release digest. Compare the served page files.
    def page(site, build):
        if not re.fullmatch(r"[a-f0-9]{12}", build):
            raise ValueError("invalid page build ID")
        root = site / "p" / build
        files = {f.relative_to(root): hashlib.sha256(f.read_bytes()).digest()
                 for f in root.rglob("*") if f.is_file()}
        if Path("app.js") not in files:
            raise ValueError("missing page code")
        files[Path("../index.html")] = (site / "index.html").read_bytes().replace(
            f"p/{build}/".encode(), b"p/BUILD/")
        return files

    if page(base, old_build) != page(extra, new_build):
        raise ValueError("the page files differ")
    return digest


def triplet(site, digest, selected, pair):
    label = "with" if selected else "without"
    print(f"Pair {pair}, {label} the Firefox pack.", flush=True)
    env = dict(os.environ, OUT=str(site), FIREFOX_COMPARE_PACK=digest)
    cmd = ["node", str(Path(__file__).with_name("firefox-start.mjs")), "1"]
    times = {}
    delivery = None
    with subprocess.Popen(cmd, env=env, text=True, stdout=subprocess.PIPE) as run:
        for line in run.stdout:
            print(line, end="", flush=True)
            if not line.startswith('{"trial":'):
                continue
            row = json.loads(line)
            if "phase" in row:
                phase = row["phase"]
                if phase in times or type(row["ms"]) is not int or row["ms"] <= 0:
                    raise ValueError("invalid or repeated launch time")
                window = row["windowMs"]
                if type(window) is not int or not 0 < window <= row["ms"]:
                    raise ValueError("missing or invalid Firefox toolbar time")
                times[phase] = {"page": row["ms"], "toolbar": window}
            if "selected" in row:
                delivery = row
        if run.wait():
            raise ValueError("Firefox launch series failed")
    if list(times) != ["first", "second", "return"] or not delivery or delivery["selected"] != selected or delivery["pack"] != digest:
        raise ValueError("incomplete launch or pack delivery result")
    return times


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("base", type=Path)
    p.add_argument("extra", type=Path)
    p.add_argument("--pairs", type=int, default=9)
    args = p.parse_args()
    if args.pairs < 1:
        p.error("give a positive pair count")
    digest = check_sites(args.base, args.extra)
    rows = []
    for pair in range(1, args.pairs + 1):
        order = [False, True] if pair % 2 else [True, False]
        rows.append({on: triplet(args.extra if on else args.base, digest, on, pair) for on in order})
    for metric in ("toolbar", "page"):
        print(f"| Firefox {metric} | Pairs | Base median ms | Extra median ms | Paired difference median ms |")
        print("| --- | ---: | ---: | ---: | ---: |")
        for phase in ("first", "second", "return"):
            base = [row[False][phase][metric] for row in rows]
            extra = [row[True][phase][metric] for row in rows]
            print(f"| {phase} | {len(rows)} | {median(base)} | {median(extra)} | "
                  f"{median(b - a for a, b in zip(base, extra))} |")


if __name__ == "__main__":
    main()
