#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Recover the locked Firefox test inputs from a static release and their sidecars."""

import argparse
import hashlib
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory


def copy_checked(parts, dst, pin):
    digest = hashlib.sha256()
    size = 0
    with dst.open("xb") as output:
        for part in parts:
            with part.open("rb") as stream:
                while data := stream.read(1 << 20):
                    size += len(data)
                    if size > pin["size"]:
                        raise ValueError(f"{dst.name}: too many bytes")
                    digest.update(data)
                    output.write(data)
    if size != pin["size"] or digest.hexdigest() != pin["sha256"]:
        raise ValueError(f"{dst.name}: size or SHA-256 differs from the release lock")


def recover(site, sidecars, dest):
    lock = json.loads((Path(__file__).resolve().parents[2] / "inputs.lock.json").read_bytes())["release"]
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
    if dest.exists():
        raise FileExistsError(dest)
    with TemporaryDirectory(dir=dest.parent) as tmp:
        root = Path(tmp) / "inputs"
        disks = root / "layers" / "debian"
        disks.mkdir(parents=True)
        (root / "packs").mkdir()
        assets = [(spec[k], root / spec[k]) for k in ("image", "kernel")]
        assets += [(name, root / "packs" / name) for name in spec["packs"]]
        assets += [(layers[name], disks / name) for name in names]
        for name, dst in assets:
            pin = files[name]
            directory = site / "c" / pin["sha256"]
            members = release["parts"][pin["sha256"]]["files"]
            if not members or any(not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*", member) for member in members):
                raise ValueError(f"{name}: invalid file list")
            copy_checked((directory / member for member in members), dst, pin)
        image_meta = str(Path(spec["image"]).with_suffix(".json"))
        metadata = [(image_meta, root / image_meta)]
        metadata += [(layers[name], disks / name) for name in ("desktop.json", "desktop+firefox.json")]
        for name, dst in metadata:
            copy_checked([sidecars / name], dst, files[name])
        (root / "packs" / "abi.txt").write_text(spec["packAbi"] + "\n")
        root.rename(dest)
    print(f"Verified {len(assets)} release assets and {len(metadata)} sidecars.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("site", "sidecars", "dest"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    recover(args.site, args.sidecars, args.dest)
