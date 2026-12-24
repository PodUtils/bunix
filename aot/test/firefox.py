#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Run in the guest as its desktop user. Render a local page in a new profile."""

import struct
import subprocess
import tempfile
import zlib
from pathlib import Path


def check_png(data):
    if data[:8] != bytes.fromhex("89504e470d0a1a0a"):
        raise ValueError("Firefox did not write a PNG")
    offset = 8
    compressed = bytearray()
    header = None
    while offset + 12 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, offset)
        end = offset + 8 + size
        chunk = data[offset + 8:end]
        if end + 4 > len(data) or zlib.crc32(kind + chunk) != struct.unpack_from(">I", data, end)[0]:
            raise ValueError("Incomplete PNG chunk")
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", chunk)
        elif kind == b"IDAT":
            compressed.extend(chunk)
        offset = end + 4
        if kind == b"IEND":
            break
    else:
        raise ValueError("Missing PNG end")
    if header not in ((320, 200, 8, 2, 0, 0, 0), (320, 200, 8, 6, 0, 0, 0)):
        raise ValueError(f"Unexpected screenshot format: {header}")
    pixels = zlib.decompress(compressed)
    channels = 3 if header[3] == 2 else 4
    # All five PNG filters use zero neighbours for the first pixel.
    expected = bytes.fromhex("176639ff" if channels == 4 else "176639")
    if len(pixels) != 200 * (1 + 320 * channels) or pixels[0] > 4 or pixels[1:1 + channels] != expected:
        raise ValueError("The screenshot does not contain the test page")


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        profile = root / "profile"
        profile.mkdir()
        page = root / "page.html"
        page.write_text("<!doctype html><style>html{background:#176639}</style><p>Offline pack check</p>", encoding="utf-8")
        shot = root / "shot.png"
        result = subprocess.run(["firefox-esr", "--headless", "--no-remote", "--profile", profile,
            "--window-size", "320,200", "--screenshot", shot, page.as_uri()], capture_output=True, timeout=600)
        if result.returncode:
            raise RuntimeError(f"Firefox exit {result.returncode}: {result.stderr[-800:].decode(errors='replace')}")
        check_png(shot.read_bytes())
        print("320 x 200 PNG with the expected page colour")


if __name__ == "__main__":
    main()
