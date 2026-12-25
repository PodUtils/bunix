#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Recover the locked Firefox test inputs from a static release and their sidecars."""

import argparse
import hashlib
import json
import re
import shutil
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory


def check_parts(parts, name, pin, dst=None):
    digest = hashlib.sha256()
    size = 0
    with (dst.open("xb") if dst else nullcontext()) as output:
        for part in parts:
            with part.open("rb") as stream:
                while data := stream.read(1 << 20):
                    size += len(data)
                    if size > pin["size"]:
                        raise ValueError(f"{name}: too many bytes")
                    digest.update(data)
                    if output is not None:
                        output.write(data)
    if size != pin["size"] or digest.hexdigest() != pin["sha256"]:
        raise ValueError(f"{name}: size or SHA-256 differs from the release lock")


def site_assets(site, lock):
    files, spec = lock["files"], lock["site"]
    key = json.loads((site / "site.json").read_bytes())["release"]
    if not re.fullmatch("[0-9a-f]{64}", key):
        raise ValueError("invalid release digest")
    raw = (site / "c" / key / "release.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != key:
        raise ValueError("release manifest digest differs")
    release = json.loads(raw)
    system = release["systems"]["debian"]
    layers = spec["layers"]["debian"]
    # Offline setup must offer the desktop before the user can add Firefox.
    selections = [
        (["desktop"], ["desktop.erofs", "desktop.select.erofs"]),
        (["browser", "desktop"], ["desktop.erofs", "firefox.erofs", "desktop+firefox.select.erofs"]),
    ]
    for features, parts in selections:
        wanted = [files[layers[name]]["sha256"] for name in parts]
        if not any(sorted(s["features"]) == features and s["layers"] == wanted
                   for s in system.get("selections", [])):
            raise ValueError(f"missing locked selection: {', '.join(features)}")
    names = dict.fromkeys(name for _, parts in selections for name in parts)
    if (system["image"] != files[spec["image"]]["sha256"] or system["kernel"] != files[spec["kernel"]]["sha256"]
            or system["packs"] != [files[name]["sha256"] for name in spec["packs"]]):
        raise ValueError("unexpected kernel, image or base packs")
    assets = [(spec[k], Path(spec[k])) for k in ("image", "kernel")]
    assets += [(name, Path("packs") / name) for name in spec["packs"]]
    assets += [(layers[name], Path("layers/debian") / name) for name in names]
    for name, path in assets:
        pin = files[name]
        directory = site / "c" / pin["sha256"]
        members = release["parts"][pin["sha256"]]["files"]
        if not members or any(not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*", member) for member in members):
            raise ValueError(f"{name}: invalid file list")
        yield name, path, [directory / member for member in members], pin


def system_for_trial(root, baseline, image):
    # The page checks both the package test and the exact layer selection.
    current = Path(__file__).resolve().parents[2] / "app/systems/debian"
    tested = json.loads((current / "tried.json").read_bytes())
    old = json.loads(baseline.read_bytes())
    if tested["image"] != image or old["image"] != image:
        raise ValueError("package and selection trials must use the locked image")
    selections = {k: old["selections"][k] for k in ("desktop", "browser+desktop")}
    if not all(re.fullmatch("[0-9a-f]{64}", v) for v in selections.values()):
        raise ValueError("invalid selection trial digest")
    root.mkdir()
    for name in ("system.json", "features.json"):
        shutil.copyfile(current / name, root / name)
    (root / "tried.json").write_text(json.dumps({**tested, "selections": selections}))


def recover(site, sidecars, dest, lock, tried=None):
    if dest.exists():
        raise FileExistsError(dest)
    files, spec = lock["files"], lock["site"]
    layers = spec["layers"]["debian"]
    with TemporaryDirectory(dir=dest.parent) as tmp:
        root = Path(tmp) / "inputs"
        disks = root / "layers" / "debian"
        disks.mkdir(parents=True)
        (root / "packs").mkdir()
        assets = list(site_assets(site, lock))
        for name, path, members, pin in assets:
            check_parts(members, name, pin, root / path)
        image_meta = str(Path(spec["image"]).with_suffix(".json"))
        metadata = [(image_meta, root / image_meta)]
        metadata += [(layers[name], disks / name) for name in ("desktop.json", "desktop+firefox.json")]
        for name, dst in metadata:
            check_parts([sidecars / name], name, files[name], dst)
        (root / "packs" / "abi.txt").write_text(spec["packAbi"] + "\n")
        if tried is not None:
            system_for_trial(root / "system", tried, files[spec["image"]]["sha256"])
        root.rename(dest)
    print(f"Verified {len(assets)} release assets and {len(metadata)} sidecars.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock", type=Path, default=Path(__file__).resolve().parents[2] / "inputs.lock.json")
    parser.add_argument("--tried", type=Path, help="baseline Debian tried.json for a diagnostic site rebuild")
    parser.add_argument("--check-site", action="store_true", help="verify the served assets without copying them")
    parser.add_argument("site", type=Path)
    parser.add_argument("sidecars", type=Path, nargs="?")
    parser.add_argument("dest", type=Path, nargs="?")
    args = parser.parse_args()
    lock = json.loads(args.lock.read_bytes())["release"]
    if args.check_site:
        if args.sidecars or args.dest or args.tried:
            parser.error("--check-site takes only the site directory")
        assets = list(site_assets(args.site, lock))
        for name, _, members, pin in assets:
            check_parts(members, name, pin)
        print(f"Verified {len(assets)} release assets.")
    else:
        if not args.sidecars or not args.dest:
            parser.error("supply the sidecar and destination directories")
        recover(args.site, args.sidecars, args.dest, lock, args.tried)
