// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { test } from "node:test";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";
import { random } from "../random.ts";

const opts = { batch: 4, waitMs: 0 };
const old = dataOf(1, 0, 3);

async function saved() {
	const dir = new ModelDir({ later: true });
	const disk = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await disk.format({ size: 32 * BLOCK, segment: 256 * 1024 });
	await disk.write(0, [old]);
	const { point, done } = disk.sealLater();
	await done;
	await disk.stop();
	return { dir, point };
}

async function read(disk: SegDisk) {
	const data = new Uint8Array(old.length);
	await disk.read(0, [data]);
	return data;
}

test("two returns with pending changes keep the sealed disk through a kill and a cut", async () => {
	for (const powerFirst of [false, true]) {
		const { dir, point } = await saved();
		for (const power of [powerFirst, !powerFirst]) {
			const v = new SegDevice(await SegDisk.open(dir.mount(), opts));
			try {
				assert.deepEqual(v.disk.point, point);
				v.hold.begin(BLOCK);
				v.hold.locked = true;
				const before = dir.changes;
				let notified = false;
				void v.whenFlushed(v.flushSeq).then(() => { notified = true; });
				const pending = [
					v.write(0, [dataOf(2, 0, 2)]),
					v.discard(BLOCK, BLOCK),
					v.writeZeroes(2 * BLOCK, BLOCK),
					v.flush(),
				];
				let completed = 0;
				for (const p of pending) Promise.resolve(p).then(() => completed++);
				v.hold.end();
				await turn();
				assert.equal(completed, 0);
				assert.equal(notified, false, "a held flush must not notify a waiter of completion");
				assert.deepEqual(v.disk.point, point);
				assert.deepEqual(await read(v.disk), old);
				assert.equal(dir.changes, before);
				if (power) dir.powerCut(random(921));
				else dir.kill();
			} finally {
				v.close();
			}
		}
		const again = await SegDisk.open(dir.mount(), opts);
		try {
			assert.deepEqual(again.point, point);
			assert.deepEqual(await read(again), old);
		} finally {
			again.close();
		}
	}
});

test("release submits each change once with its flush in place", async () => {
	const { dir } = await saved();
	const disk = await SegDisk.open(dir.mount(), opts), v = new SegDevice(disk);
	const calls: string[] = [];
	const write = disk.write.bind(disk), flush = disk.flush.bind(disk);
	const gate = Promise.withResolvers<void>();
	disk.write = (off, views) => {
		calls.push(`write ${views[0]![0]}`);
		return write(off, views);
	};
	disk.flush = async () => {
		calls.push("flush");
		await flush();
		await gate.promise;
	};
	try {
		v.hold.begin();
		let answered = false, notified = false;
		const waiter = v.whenFlushed(v.flushSeq).then(() => { notified = true; });
		const first = v.write(0, [dataOf(2, 0, 1)]);
		const barrier = Promise.resolve(v.flush()).then(() => { answered = true; });
		const second = v.write(0, [dataOf(3, 0, 1)]);
		await turn();
		assert.deepEqual(calls, [], "a write reached the disk during the hold");
		assert.equal(answered, false, "a flush answered during the hold");
		v.hold.end();
		v.hold.end();
		const late = v.write(0, [dataOf(4, 0, 1)]);
		await Promise.all([first, second, late]);
		await turn();
		assert.deepEqual(calls, ["write 2", "flush", "write 3", "write 4"], "release changed submission order");
		assert.deepEqual([v.flushSeq, answered, notified], [1, false, false]);
		gate.resolve();
		await Promise.all([barrier, waiter]);
		assert.deepEqual((await read(disk)).subarray(0, BLOCK), dataOf(4, 0, 1));
		// This flush starts after all three writes have completed.
		await v.flush();
		dir.powerCut(() => 0.999);
		const again = await SegDisk.open(dir.mount(), opts);
		try {
			assert.deepEqual((await read(again)).subarray(0, BLOCK), dataOf(4, 0, 1));
		} finally {
			again.close();
		}
	} finally {
		gate.resolve();
		v.close();
	}
});
