# SPDX-License-Identifier: 0BSD
"""Measure checkpoints of two sparse ext4 images on the native file backend."""
import errno
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
browser = "--browser" in sys.argv[1:]
versions = [v for v in sys.argv[1:] if v != "--browser"]
for gib in (1, 8):
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        tree = root / "tree"
        tree.mkdir()
        count = 4096 * gib
        for n in range(count):
            directory = tree / str(n // 256)
            directory.mkdir(exist_ok=True)
            (directory / str(n)).write_bytes((n + 1).to_bytes(4, "little") * 1024)
        image = root / "disk.ext4"
        with image.open("wb") as target:
            target.truncate(gib * 1024**3)
        subprocess.run(["mke2fs", "-q", "-F", "-t", "ext4", "-b", "4096",
                        "-d", tree, image], check=True)
        extents = []
        with image.open("rb") as source:
            at = 0
            while at < image.stat().st_size:
                try:
                    start = os.lseek(source.fileno(), at, os.SEEK_DATA)
                except OSError as error:
                    if error.errno != errno.ENXIO:
                        raise
                    break
                at = os.lseek(source.fileno(), start, os.SEEK_HOLE)
                extents.append([start, at])
        ranges = root / "extents.json"
        ranges.write_text(json.dumps(extents))
        print(f"{gib} GiB ext4, {count} guest files, 4096 bytes per file", flush=True)
        for version in versions:
            if browser:
                # Serve the same workload and driver beside each version of the disk.
                with tempfile.TemporaryDirectory(dir=root) as copy:
                    disk = Path(copy)
                    shutil.copytree(version, disk / "src")
                    shutil.copytree(here.parent / "browser", disk / "test/browser")
                    review = disk / "test/review"
                    review.mkdir()
                    for name in ("checkpoint-browser.mjs", "checkpoint-worker.mjs", "checkpoint-sample.mjs"):
                        shutil.copy2(here / name, review)
                    label = "candidate" if version == "disk/src" else "parent"
                    subprocess.run(["node", review / "checkpoint-browser.mjs", label,
                                    image, ranges, root], check=True)
                continue
            subprocess.run(["node", here / "checkpoint-cost.mjs", version,
                            image, ranges, root], check=True)
