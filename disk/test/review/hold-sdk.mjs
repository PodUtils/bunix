// SPDX-License-Identifier: 0BSD
// Drive the actual wasm imports. Check the status, interrupt and completed
// request pointer that Linux sees on each side of a delayed backend flush.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { ModelDir } from "../model.ts";
import { BLOCK, dataOf } from "../history.ts";

const path = resolve(process.env.WORK ?? "app/.work", "sdk/js/core/block.ts");
const { BlockHost, IRQ_BLOCK } = await import(pathToFileURL(path).href);

for (const fail of [false, true]) test(`guest reaps a held flush only after backend ${fail ? "failure" : "success"}`, async () => {
	const dir = new ModelDir(), opts = { waitMs: 0, batch: 2 };
	const disk = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await disk.format({ size: 16 * BLOCK, segment: 262144 });
	const old = dataOf(5, 0, 1), next = dataOf(6, 0, 1);
	await disk.write(0, [old]);
	disk.seal();
	const dev = new SegDevice(disk), gate = Promise.withResolvers();
	const flush = disk.flush.bind(disk);
	disk.flush = async () => {
		await gate.promise;
		if (fail) throw new Error("flush failed");
		await flush();
	};
	const bytes = new Uint8Array(new WebAssembly.Memory({ initial: 1, maximum: 1 }).buffer);
	const dv = new DataView(bytes.buffer), irqs = [];
	const host = new BlockHost({
		u8: () => bytes, dv: () => dv, log() {}, irqAddr: 0,
		setIrqBits: n => irqs.push(n), wake() {},
	}, [dev]);
	const { wasm_driver_block_submit: submit, wasm_driver_block_reap: reap } = host.imports();
	const write = 64, barrier = 128, read = 192, src = 4096, dst = 8192;
	const req = (p, op, addr) => {
		dv.setUint32(p + 4, op, true);
		dv.setBigUint64(p + 16, BigInt(addr ? BLOCK : 0), true);
		dv.setUint32(p + 24, addr ? 1 : 0, true);
		dv.setInt32(p + 28, -1234, true);
		dv.setBigUint64(p + 32, BigInt(addr), true);
		dv.setBigUint64(p + 40, BigInt(addr ? BLOCK : 0), true);
		return submit(BigInt(p));
	};
	const status = p => dv.getInt32(p + 28, true);
	try {
		dev.hold.begin();
		dev.hold.locked = true;
		bytes.set(next, src);
		assert.equal(req(write, 1, src), 1);
		assert.equal(req(barrier, 2, 0), 1);
		assert.equal(req(read, 0, dst), 0);
		assert.deepEqual(bytes.slice(dst, dst + BLOCK), old);
		dev.hold.end();
		await turn();
		assert.deepEqual([status(write), status(barrier), host.inflight, reap(), irqs.length], [-1234, -1234, 2, 0n, 0]);
		dev.hold.locked = false;
		await turn();
		assert.deepEqual([status(write), status(barrier), host.inflight, reap(), reap()], [0, -1234, 1, BigInt(write), 0n]);
		assert.equal(req(read, 0, dst), 0);
		assert.deepEqual(bytes.slice(dst, dst + BLOCK), next);
		gate.resolve();
		await turn();
		assert.deepEqual([status(barrier), host.inflight, reap(), reap()], [fail ? -5 : 0, 0, BigInt(barrier), 0n]);
		assert.deepEqual(irqs, [1 << IRQ_BLOCK, 1 << IRQ_BLOCK]);
	} finally {
		gate.resolve();
		dev.close();
	}
});
