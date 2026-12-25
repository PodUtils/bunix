// SPDX-License-Identifier: 0BSD
// Feed a held write through the SDK's real submit, snapshot busy check and
// reap paths. Count device submissions and guest completions separately.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { OLDER, SAVED } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

const core = resolve(process.env.WORK ?? "app/.work", "sdk/js/core");
const { BlockHost } = await import(pathToFileURL(resolve(core, "block.ts")).href);
const { Kernel } = await import(pathToFileURL(resolve(core, "kernel.ts")).href);

test("a waiting SDK write stays out of the save and completes exactly once after cancellation", async t => {
	const main = await savedDisk("main"), memory = new Uint8Array(1048576), dv = new DataView(memory.buffer);
	const io = new BlockHost({ u8: () => memory, dv: () => dv, log() {}, setIrqBits() {}, wake() {} }, [main]);
	const { wasm_driver_block_submit: submit, wasm_driver_block_reap: reap } = io.imports();
	let writes = 0, commits = 0, busy = 0;
	const write = main.disk.write.bind(main.disk);
	main.disk.write = (...args) => { writes++; return write(...args); };
	const w = await bootWorker(t, main, { kernel: { async snapshot(o) {
		if (io.inflight || io.done.length) {
			let error;
			const kernel = { snapshotWaiter: { reject: e => { error = e; } }, cstr: () => "", block: io, netRx: [],
				vsock: { blocker: () => "" }, shm: { busy: false }, virtio: { blocker: () => "" } };
			assert.ok(Kernel.prototype.snapshotPoint.call(kernel, 0, 0n) < 0);
			assert.match(error.message, /block requests.*in flight/);
			busy++;
			throw error;
		}
		const seal = main.snapshotSeal();
		await seal.done;
		await o.commit({ memory, input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
		commits++;
		await o.hold();
	} } });
	const ptr = 64;
	dv.setUint32(ptr + 4, 1, true);
	dv.setBigUint64(ptr + 16, 4096n, true);
	dv.setUint32(ptr + 24, 1, true);
	dv.setInt32(ptr + 28, -1234, true);
	dv.setBigUint64(ptr + 32, 4096n, true);
	dv.setBigUint64(ptr + 40, 4096n, true);
	memory.fill(61, 4096, 8192);
	assert.equal(submit(BigInt(ptr)), 1);
	assert.equal(await w.closeAnswer(), OLDER);
	main.hold.end();
	assert.deepEqual([writes, commits, io.inflight, reap(), dv.getInt32(ptr + 28, true)], [0, 0, 1, 0n, -1234]);
	w.send({ t: "go-on" });
	w.send({ t: "go-on" });
	await turn();
	assert.deepEqual([writes, io.inflight, dv.getInt32(ptr + 28, true), reap(), reap()], [1, 0, 0, BigInt(ptr), 0n]);
	await main.flush();
	assert.equal(await w.closeAnswer(), SAVED);
	assert.equal(commits, 1);
	const diskState = main.snapshotState(), data = new Uint8Array(4096);
	await main.read(0, [data]);
	assert.ok(data.every(b => b === 61));
	w.vm.close();
	const file = await w.reopen();
	try {
		const restored = new Uint8Array(memory.length);
		await file.load(restored, restored.length);
		assert.ok(Buffer.from(restored).equals(memory));
		assert.deepEqual(file.meta().disks, [diskState]);
	} finally {
		file.close();
	}
	t.diagnostic(`${busy} SDK busy refusals, ${writes} device write, 1 guest completion, ${commits} new save`);
});
