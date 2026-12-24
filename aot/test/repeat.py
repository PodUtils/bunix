# SPDX-License-Identifier: 0BSD
"""Build the same recorded code in two different extracted trees."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from abi_guests import guest

AOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(AOT))
from a64aot.elf import Elf
from a64aot.profile import Profile


def build(work, number):
    root = work / f"tree-{number}"
    out = work / f"pack-{number}"
    root.mkdir()
    out.mkdir()
    names = ("first", "second")
    for index in ((0, 1) if number == 1 else (1, 0)):
        name = names[index]
        program = root / name
        program.write_bytes(guest(index + 1))
        os.link(program, root / (name + "-link"))
        if number == 1:
            page, hashes = next(iter(Profile.pages(Elf(program))))
            assert page == 0x400
            counts = {min(hashes): [0, 16]}
            (work / (name + ".json")).write_text(json.dumps({"counts": counts}))
    subprocess.run([sys.executable, AOT / "aot.py", "--root", root, "--report-dir", out,
                    "--profile", str(work / "first.json") + ":10", "--profile", work / "second.json",
                    "--words", "50000", "--workload", "boot,shell,python",
                    "-j", str(number), "-o", out],
                   env=dict(os.environ, PYTHONHASHSEED=str(number)), check=True, timeout=90)
    files = (out / "files.txt").read_text().splitlines()
    if [line.split("\t")[1] for line in files] != list(names):
        raise ValueError(f"unexpected source selection: {files}")
    return out


def main():
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        first, second = (build(work, number) for number in (1, 2))
        for name in ("pack.wasm", "files.txt", "omitted.jsonl", "covered.txt"):
            original = (first / name).read_bytes()
            if original != (second / name).read_bytes():
                raise ValueError(f"different bytes in {name}")
            print(f"{hashlib.sha256(original).hexdigest()}  {name}")


if __name__ == "__main__":
    main()
