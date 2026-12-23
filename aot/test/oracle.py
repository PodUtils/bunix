# SPDX-License-Identifier: 0BSD
"""Run the test instructions on QEMU and capture both sides of each call."""

import os
import random
import re
import struct
import subprocess
from pathlib import Path

from asm import Asm, elf

DRIVER = 0x400000
CODE = 0x500000
BUFFER = 0x600000
DATA = 0x700000
INPUT = 0x800000
REGS = 800
MEM = 8192
SVC = 0xd4000001
RET = 0xd65f03c0


def encode(lines):
	cmd = [os.path.join(os.environ.get("LLVM", ""), "llvm-mc"),
		"-triple=aarch64", "-mattr=+v8.4a,+fp16", "-show-encoding"]
	r = subprocess.run(cmd, input="\n".join(lines) + "\n", text=True,
		capture_output=True, check=True)
	raw = re.findall(r"encoding: \[([^\]]+)\]", r.stdout)
	if len(raw) != len(lines):
		raise ValueError(f"assembled {len(raw)} of {len(lines)} instructions")
	return [int.from_bytes(bytes(int(b, 16) for b in s.split(",")), "little") for s in raw]


def snapshot(a, base, pc):
	# Use the kernel register layout. Save the scratch register before use.
	for r in range(0, 30, 2):
		a.stp(r, r + 1, base, 8 * r)
	a.str(30, base, 240)
	a.addi(26, 31, 0)
	a.str(26, base, 248)
	a.const(26, pc)
	a.str(26, base, 256)
	for off, mrs in ((264, 0xd53b4200), (268, 0xd53b4400), (272, 0xd53b4420)):
		a.w(mrs | 26)
		a.w(0xb9000000 | (off // 4) << 10 | base << 5 | 26)
	for r in range(0, 32, 2):
		a.w(0xad000000 | (18 + r) << 15 | (r + 1) << 10 | base << 5 | r)
	a.ldr(26, base, 208)


def write(a, address, size):
	a.movz(0, 1)
	a.const(1, address)
	a.movz(2, size)
	a.movz(8, 64)
	a.w(SVC)


def reference(directory, cases, seed):
	"""Each case has a name and a list of assembly instructions, ending before RET."""
	d = Path(directory)
	d.mkdir(parents=True, exist_ok=True)
	rng = random.Random(seed)
	code, driver = Asm(CODE), Asm(DRIVER)
	samples = bytearray()
	data = rng.randbytes(MEM)
	entries = []
	lines = [s for _, group in cases for s in group]
	assembled = iter(encode([s for s in lines if not s.startswith(".inst ")]))
	words = iter([int(s[6:], 16) if s.startswith(".inst ") else next(assembled) for s in lines])
	for i, (name, lines) in enumerate(cases):
		pc = code.pc
		entries.append(pc)
		driver.labels[name] = pc
		for _ in lines:
			code.w(next(words))
		# Make lazy flags visible in the register file before comparing.
		code.w(0xd53b421f)  # MRS XZR, NZCV
		code.w(RET)
		driver.const(26, INPUT + len(samples))
		values = bytearray(rng.randbytes(768))
		# Signed zero, a quiet NaN with a payload, and a signalling NaN.
		struct.pack_into("<4Q", values, 256, 1 << 63, 0x7ff800000000002a,
			0x7ff0000000000001, 0x7ff0000000000000)
		samples.extend(values)
		for r in range(0, 26, 2):
			driver.ldp(r, r + 1, 26, r * 8)
		for r in range(0, 32, 2):
			driver.w(0xad400000 | (16 + r) << 15 | (r + 1) << 10 | 26 << 5 | r)
		driver.const(27, BUFFER)
		driver.const(28, BUFFER + REGS)
		driver.const(29, DATA + 4088)
		driver.movz(26, (i % 16) << 12, 1)
		driver.w(0xd51b4200 | 26)
		done = driver.new()
		driver.adr(30, done)
		snapshot(driver, 27, pc)
		driver.bl(name)
		driver.at(done)
		snapshot(driver, 28, driver.pc)
		write(driver, BUFFER, REGS * 2)
		write(driver, DATA, MEM)
	driver.movz(0, 0)
	driver.movz(8, 93)
	driver.w(SVC)
	text = (CODE, code.bytes(), 5, 0)
	guest = d / "reference.elf"
	guest.write_bytes(elf(DRIVER, [(DRIVER, driver.bytes(), 5, 0), text,
		(BUFFER, bytes(REGS * 2), 6, 0), (DATA, data, 6, 0), (INPUT, samples, 4, 0)]))
	guest.chmod(0o755)
	pointers = struct.pack(f"<{len(entries)}Q", *entries)
	(d / "cases.elf").write_bytes(elf(CODE, [text, (BUFFER, pointers, 6, 0)]))
	(d / "initial.bin").write_bytes(data)
	r = subprocess.run(["qemu-aarch64", "-cpu", "max", guest], capture_output=True, timeout=60)
	if r.returncode:
		raise RuntimeError(f"QEMU exited {r.returncode}: {r.stderr.decode(errors='replace')}")
	want = len(cases) * (2 * REGS + MEM)
	if not cases or len(r.stdout) != want:
		raise ValueError(f"QEMU wrote {len(r.stdout)} bytes for {len(cases)} cases, expected {want}")
	(d / "states.bin").write_bytes(r.stdout)
	return entries


def fault_reference(directory, name, prefix, insn, signal, address, seed):
	"""Capture the committed prefix, then run the faulting word in the same guest."""
	from a64aot.elf import Elf
	import resource

	d = Path(directory)
	pc, = reference(d, [(name, prefix)], seed)
	stop = pc + 4 * len(prefix)
	word, = encode([insn])
	for file in ("cases.elf", "reference.elf"):
		path = d / file
		at = Elf(path).off(stop)
		raw = bytearray(path.read_bytes())
		assert struct.unpack_from("<I", raw, at)[0] == 0xd53b421f
		struct.pack_into("<I", raw, at, word)
		path.write_bytes(raw)
	# The failed access must produce the expected Linux signal at this address.
	def no_core():
		resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
	r = subprocess.run(["qemu-aarch64", "-cpu", "max", "-strace", "./reference.elf"],
		cwd=d, capture_output=True, timeout=10, preexec_fn=no_core)
	trace = r.stderr.decode("utf-8", errors="replace")
	match = re.search(r"--- (SIGBUS|SIGSEGV) .*?si_addr=(0x[0-9a-fA-F]+)", trace)
	if not match or match[1] != signal.name or int(match[2], 16) != address or r.returncode != -signal:
		raise ValueError(f"{name}: QEMU exit {r.returncode}, expected {signal.name} at {address:#x}\n{trace}")
	# The prefix-only run returned to the driver. A replay starts at the fault.
	states = bytearray((d / "states.bin").read_bytes())
	struct.pack_into("<Q", states, REGS + 256, stop)
	(d / "states.bin").write_bytes(states)
	return dict(name=name, pc=pc, count=len(prefix), exit=2)
