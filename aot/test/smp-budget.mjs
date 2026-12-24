// SPDX-License-Identifier: 0BSD
// Run the two-word counter from smp.py through the kernel's pack entry.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const module = new WebAssembly.Module(readFileSync(process.argv[2]));
const section = (name) => WebAssembly.Module.customSections(module, name)[0];
const about = JSON.parse(new TextDecoder().decode(section("kwemu.about")));
const smp = process.argv[3] === "smp";
assert.equal(about.id, smp ? "3a24500476a326c5" : "f0026c4965ce17da");
const slots = 16, state = 65536, regs = 8192, pc = 0x400000;
const memory = new WebAssembly.Memory({ initial: 32, maximum: 32, shared: smp });
const table = new WebAssembly.Table({ initial: slots + about.slots, element: "anyfunc" });
const pack = new WebAssembly.Instance(module, { env: { slots, pages: 0, memory, __indirect_function_table: table } });
const index = new DataView(section("kwemu.pack"));
const first = 24 + index.getUint32(12, true) * 24;
assert.equal(index.getUint32(first, true), 0);
const mem = Buffer.from(memory.buffer);
const slot = state + 65664 + 32 * (((pc >>> 2) ^ (pc >>> 13)) & 2047);
mem.writeBigUInt64LE(BigInt(pc), slot);
mem.writeBigUInt64LE(1n, slot + 8);
mem.writeUInt32LE(slots + index.getUint32(first + 4, true), slot + 16);
mem.writeUInt32LE(index.getUint32(first + 8, true), slot + 20);
const budgets = [0, 1, 2, 63, 64, 65, 4096];
if (smp) budgets.push(4294967297);
for (const budget of budgets) {
    mem.writeBigUInt64LE(0n, regs);
    const r = pack.exports.enter(BigInt(regs), BigInt(state), BigInt(pc), BigInt(budget));
    const turns = Math.floor((smp ? Math.min(budget, 64) : budget) / 2);
    assert.equal(Number(r >> 8n), budget - 2 * turns);
    assert.equal(Number(r & 255n), 5);
    assert.equal(mem.readBigUInt64LE(regs), BigInt(turns));
    assert.equal(mem.readBigUInt64LE(regs + 256), BigInt(pc));
}
console.log(`${budgets.length} budgets agree for ${smp ? "shared" : "private"} memory`);
