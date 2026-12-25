# SPDX-License-Identifier: 0BSD
"""Measure checkpoints of two sparse ext4 images on the native file backend."""
import errno
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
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
        for version in sys.argv[1:]:
            subprocess.run(["node", here / "checkpoint-cost.mjs", version,
                            image, ranges, root], check=True)
