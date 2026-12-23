#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""A build changes only pack.wasm in its output directory, and a build that
fails keeps the old pack.
usage: build.py ELF"""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from asm import Asm, elf

AOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../aot.py")
sys.path.insert(0, os.path.dirname(AOT))
from a64aot.elf import Elf
from a64aot.profile import Profile
from a64aot.wasm import Reader, sections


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
# Three one-word functions ran equally often. A one-word budget still buys
# one function. The lowest address breaks the tie.
with tempfile.TemporaryDirectory() as scratch:
	root = Path(scratch)
	code = Asm(0x400000)
	for _ in range(3):
		code.w(0xd65f03c0)
	guest = root / "guest"
	guest.write_bytes(elf(code.base, [(code.base, code.bytes(), 5, 0),
		(0x500000, b"".join((code.base + n).to_bytes(8, "little") for n in (0, 4, 8)), 6, 0)]))
	_, hashes = next(iter(Profile.pages(Elf(guest))))
	profile = root / "profile.json"
	profile.write_text(json.dumps({"counts": {min(hashes): [8, 10, 4, 10, 0, 10]}}), encoding="utf-8")
	subprocess.run([sys.executable, AOT, "--profile", profile, "--words", "1",
		"-o", root, guest], check=True)
	custom = {}
	for kind, data in sections((root / "pack.wasm").read_bytes()):
		if kind == 0:
			r = Reader(data)
			name = r.bytes(r.u())
			custom[name] = data[r.p:]
	assert json.loads(custom[b"kwemu.about"])["words"] == 1
	index = custom[b"kwemu.pack"]
	pages = int.from_bytes(index[12:16], "little")
	assert int.from_bytes(index[16:20], "little") == 1
	pos = 24 + 24 * pages
	assert int.from_bytes(index[pos:pos + 4], "little") & 4095 == 0

	# Build from a profile and a root, with no manual list of ELF files.
	# The first hard-link name in directory order can depend on extraction.
	tree = root / "tree"
	tree.mkdir()
	late = tree / "z guest"
	late.write_bytes(guest.read_bytes())
	os.link(late, tree / "a guest")
	other = tree / "other"
	other.write_bytes(guest.read_bytes())
	# Only the two non-entry functions ran. One should lose the tie.
	profile.write_text(json.dumps({"counts": {min(hashes): [8, 10, 4, 10]}}), encoding="utf-8")
	outputs = []
	for jobs, seed in ((1, "17"), (3, "23")):
		out = root / f"out{jobs}"
		r = subprocess.run([sys.executable, AOT, "--root", tree, "--profile", profile,
			"--words", "1", "-j", str(jobs), "-o", out], capture_output=True, text=True,
			env={**os.environ, "PYTHONHASHSEED": seed})
		assert r.returncode == 0, r.stdout + r.stderr
		rows = [json.loads(line) for line in r.stdout.splitlines() if line.startswith("{")]
		assert any(row.get("file") == "other" and row.get("reason") == "duplicate pages" for row in rows), rows
		reasons = {row["pc"]: row["reason"] for row in rows
			if row.get("file") == "a guest" and "pc" in row}
		assert reasons == {code.base: "absent from profile", code.base + 8: "word budget"}, reasons
		outputs.append(((out / "pack.wasm").read_bytes(), rows))
	assert outputs[0] == outputs[1], "build or explanation depends on job count or hash seed"

	# A profiled file can lose every word to the budget.
	code.w(0xd503201f)
	weak = tree / "low count"
	weak.write_bytes(elf(code.base, [(code.base, code.bytes(), 5, 0)]))
	_, weak_hashes = next(iter(Profile.pages(Elf(weak))))
	profile.write_text(json.dumps({"counts": {min(hashes): [0, 10], min(weak_hashes): [0, 1]}}))
	report = root / "report"
	report.mkdir()
	r = subprocess.run([sys.executable, AOT, "--root", tree, "--profile", profile,
		"--words", "1", "--report-dir", report, "-o", root / "packed"],
		capture_output=True, text=True)
	assert r.returncode == 0, r.stdout + r.stderr
	assert str(tree) not in r.stdout, r.stdout
	assert (report / "files.txt").read_text().splitlines() == ["90.909\ta guest"]
	assert any(row["file"] == weak.name and row["reason"] == "word budget"
		for row in map(json.loads, (report / "omitted.jsonl").read_text().splitlines()))

print("all right")
