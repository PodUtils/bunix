# SPDX-License-Identifier: 0BSD
"""origin.py: the table of sums in ORIGIN.md, from the files as they are now.   python design/origin.py [--check]

The words above the line "## Sums" are written by hand: where each group was
made, and with which call. With --check it only says if a file has changed."""
import hashlib
import sys
from pathlib import Path

here = Path(__file__).parent
GROUPS = ("fonts/*.woff2", "mark/*.png", "scene/photos/*.webp", "shots/*.webp", "shots/relief/**/*.webp", "shots/relief/inline.css")
page = here/"ORIGIN.md"
head = page.read_text(encoding="utf-8").split("## Sums")[0]
lines = ["## Sums", "", "SHA-256 of each file. `python design/origin.py --check` compares them.", "", "```"]
for group in GROUPS:
    for f in sorted(here.glob(group)):
        data = f.read_bytes()
        if f.suffix == ".css":
            data = data.replace(b"\r\n", b"\n")
        lines.append(f"{hashlib.sha256(data).hexdigest()}  {f.relative_to(here).as_posix()}")
new = head+"\n".join(lines)+"\n```\n"
if "--check" in sys.argv:
    same = new == page.read_text(encoding="utf-8")
    print("origin: every sum is right" if same else "origin: a file is not the one in ORIGIN.md")
    sys.exit(not same)
page.write_text(new, encoding="utf-8", newline="\n")
print(sum(1 for l in lines if "  " in l), "files")
