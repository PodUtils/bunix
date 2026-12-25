// SPDX-License-Identifier: 0BSD
// Fail a real snapshot file operation after the disk hold drains. The live
// guest writes again and makes a new matching memory/disk pair.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { snapshotMatches } from "../../src/guard.ts";
import { DATA } from "../../src/snaphead.ts";
import { Drive, flushError, noSpace, snapshotName } from "../saves-disk.ts";
import { rng } from "../util.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const point of ["frame write", "payload flush", "slot flush"]) {
	test(`guest recovers from a failed ${point} after release`, async t => {
		const files = new ModelDir(), d = await savedDisk("main", files), drive = new Drive(rng(617));
		const memory = new Uint8Array(1048576);
		let pending, holds = 0;
		const w = await bootWorker(t, d, { drive, kernel: {
			async snapshot(options) {
				await pending;
				const seal = d.snapshotSeal();
				await seal.done;
				await options.commit({
					memory, freeMap: undefined, input: new Uint8Array(), disks: [seal.state],
				}, new AbortController().signal);
				holds++;
				return options.hold();
			},
		} });
		const first = new Uint8Array(4096).fill(21);
		pending = d.write(0, [first]);
		memory[0] = 101;
		let hit = false;
		drive.before = e => {
			if (!snapshotName(e.name)) return;
			const selected = point === "frame write" ? e.op === "write" && e.at >= DATA
				: e.op === "flush" && (point === "payload flush" ? e.at >= DATA : e.at < DATA);
			if (selected) {
				hit = true;
				throw point === "frame write" ? noSpace : flushError;
			}
		};
		const failed = await w.ask("freeze");
		assert.ok(hit, "the requested operation was reached");
		assert.ok(failed.error);
		assert.deepEqual([w.vm.frozen, holds, d.hold.on], [false, 0, false]);
		await pending;
		drive.before = undefined;
		drive.outOfSpace = true;
		assert.equal(await w.closeAnswer(), 2, "a failed replacement cannot certify the old memory");
		w.send({ t: "go-on" });
		await turn();
		drive.outOfSpace = false;
		const next = new Uint8Array(4096).fill(46);
		await d.write(4096, [next]);
		await d.flush();
		memory[0] = 102;
		memory[4096] = 53;
		const saved = await w.ask("freeze");
		assert.equal(saved.error, undefined, JSON.stringify(saved.error));
		assert.deepEqual([w.vm.frozen, holds], [true, 1]);
		assert.equal(await w.closeAnswer(), 1);

		drive.restart(true, true);
		files.powerCut(() => 0.999);
		const again = new SegDevice(await SegDisk.open(files.mount(), { name: "main", batch: 4, waitMs: 0 }));
		const snap = await w.reopen();
		try {
			const match = snapshotMatches(snap, { kernelId: "test", abi: "test", cpus: 1, memoryBytes: memory.length, disks: [again] });
			assert.ok(match.ok, JSON.stringify(match));
			const loaded = new Uint8Array(memory.length);
			await snap.load(loaded, loaded.length);
			assert.ok(Buffer.from(loaded).equals(memory));
			const blocks = new Uint8Array(8192);
			await again.read(0, [blocks]);
			assert.ok(Buffer.from(blocks).equals(Buffer.concat([first, next])));
		} finally {
			snap.close();
			again.close();
		}
	});
}
