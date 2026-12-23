// SPDX-License-Identifier: 0BSD
// Execute a pack on two mapped guest pages and compare calls with oracle.py.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const read = (name) => readFileSync(path.join(dir, name));
const cases = JSON.parse(read("cases.json"));
const states = read("states.bin"), initial = read("initial.bin");
const module = new WebAssembly.Module(read("pack.wasm"));
const section = (name) => WebAssembly.Module.customSections(module, name)[0];
const about = JSON.parse(new TextDecoder().decode(section("kwemu.about")));
assert.equal(about.id, "f0026c4965ce17da");
const index = new DataView(section("kwemu.pack"));
const u32 = (off) => index.getUint32(off, true);
assert.equal(u32(0), 0x4b50574b);
assert.equal(u32(4), 2);
const pages = new Map(), entries = new Map();
let at = 24;
for (let i = 0; i < u32(12); i++, at += 24) pages.set(u32(at + 16), u32(at + 20));
for (let i = 0; i < u32(16); i++, at += 12) {
	const key = u32(at);
	entries.set(pages.get(key >>> 12) * 4096 + (key & 4095), [u32(at + 4), u32(at + 8)]);
}
assert.equal(at, index.byteLength);
const slots = 16, memory = new WebAssembly.Memory({ initial: 32 });
const table = new WebAssembly.Table({ initial: slots + about.slots, element: "anyfunc" });
const { exports: pack } = new WebAssembly.Instance(module, {
	env: { slots, pages: 0, memory, __indirect_function_table: table },
});
const mem = Buffer.from(memory.buffer), regs = 8192, state = 65536;
const guest = 0x700000, frames = [0x100000, 0x110000];
// The exported import gives a JS callback the type of a kernel helper.
const wrapper = new WebAssembly.Module(Uint8Array.of(
	0,97,115,109,1,0,0,0, 1,9,1,96,4,126,126,126,126,1,126,
	2,7,1,1,101,1,102,0,0, 7,5,1,1,102,0,0,
));
function helper(slot, callback) {
	table.set(slot, new WebAssembly.Instance(wrapper, { e: { f: callback } }).exports.f);
}
helper(1, () => 0n);
helper(2, () => 0n);
helper(3, (_x, _cpu, raw) => {
	assert.equal(Number(raw & 0xffffffffn), 0xd53b421f, "unexpected general helper");
	assert.equal(mem.readUInt32LE(state + 16), 0, "NZCV still pending");
	return 0n;
});
helper(4, () => { throw Error("unexpected FP helper"); });

for (const base of [0x40000, 0x80000]) {
	mem.fill(255, state + base, state + base + 16 * 16384);
	for (const [i, host] of frames.entries()) {
		const va = guest + 4096 * i, page = va >>> 12;
		const slot = state + base + 16 * (page & 16383);
		mem.writeBigUInt64LE(BigInt(page), slot);
		mem.writeBigInt64LE(BigInt(host - va), slot + 8);
		initial.copy(mem, host, i * 4096, (i + 1) * 4096);
	}
}
function same(actual, expected, what) {
	const i = actual.findIndex((v, i) => v !== expected[i]);
	if (i >= 0) throw Error(`${what} byte ${i}: pack=${actual[i]} qemu=${expected[i]}`);
}
const size = 800, row = 2 * size + initial.length, budget = 10000n;
assert.equal(initial.length, 8192);
assert.equal(states.length, cases.length * row);
assert.ok(cases.length > 0);
let words = 0;
for (const [i, { name, pc, count, exit = 1 }] of cases.entries()) {
	const off = i * row, [fn, entry] = entries.get(pc) ?? [];
	assert.ok(fn !== undefined, `missing pack entry for ${name}`);
	const slot = state + 65664 + 32 * (((pc >>> 2) ^ (pc >>> 13)) & 2047);
	mem.writeBigUInt64LE(BigInt(pc), slot);
	mem.writeBigUInt64LE(1n, slot + 8);
	mem.writeUInt32LE(slots + fn, slot + 16);
	mem.writeUInt32LE(entry, slot + 20);
	mem.writeUInt32LE(0, state + 16);
	states.copy(mem, regs, off, off + size);
	const result = pack.enter(BigInt(regs), BigInt(state), BigInt(pc), budget);
	assert.equal(Number(result & 255n), exit, `${name} exit`);
	assert.equal(Number(budget - (result >> 8n)), count, `${name} instructions`);
	same(mem.subarray(regs, regs + size), states.subarray(off + size, off + size * 2), `${name} registers`);
	for (const [p, host] of frames.entries()) {
		const start = off + size * 2 + 4096 * p;
		same(mem.subarray(host, host + 4096), states.subarray(start, start + 4096), `${name} page ${p}`);
	}
	words += count;
}
console.log(`${cases.length} calls, ${words} pack instructions, ${cases.length * initial.length} memory bytes compared`);
