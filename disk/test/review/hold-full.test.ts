// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, History, changesIn, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";
import { random } from "../random.ts";

const blocks = 1024, segment = 256 * 1024;
const opts = { waitMs: 0, batch: 4 };

for (const cut of [false, true]) test(`full drive during release, ${cut ? "cut while stalled" : "retry and flush"}`, { timeout: 12000 }, async () => {
	const dir = new ModelDir(), h = new History(blocks + 1);
	const first = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await first.format({ size: (blocks + 1) * BLOCK, segment });
	await first.write(blocks * BLOCK, [dataOf(h.change(blocks, 1, false), blocks, 1)]);
	const base = h.change(blocks, 1, false);
	await first.write(blocks * BLOCK, [dataOf(base, blocks, 1)]);
	await first.stop();
	h.flushed = base;
	const stalled = Promise.withResolvers<void>();
	const d = await SegDisk.open(dir.mount(), { ...opts, onEvent: e => {
		if (e.type === "space" && e.state === "stalled") stalled.resolve();
	} });
	const v = new SegDevice(d), point = d.point;
	dir.quota = dir.bytes;
	// This change has data that compresses poorly.
	const op = h.change(0, blocks, false);
	assert.ok(Math.imul(op, 0x9e3779b1) < 0);
	const bytes = dataOf(op, 0, blocks);
	try {
		v.hold.begin();
		v.hold.locked = true;
		let complete = false;
		const change = Promise.resolve(v.write(0, [bytes])).then(() => { complete = true; });
		v.hold.end();
		assert.deepEqual(d.point, point);
		assert.equal(d.space, "ok");
		v.hold.locked = false;
		const result = await Promise.race([stalled.promise.then(() => "stalled"), change.then(() => "complete")]);
		assert.equal(result, "stalled");
		assert.equal(complete, false);
		assert.equal(d.failed, null);
		const last = new Uint8Array(BLOCK);
		await v.read(blocks * BLOCK, [last]);
		assert.deepEqual(last, dataOf(base, blocks, 1));
		if (!cut) {
			dir.quota = Infinity;
			d.retry();
			await change;
			await v.flush();
			h.flushed = op;
		}
		dir.powerCut(random(509));
	} finally {
		v.close();
	}
	// Recovery on a full drive must work too.
	dir.quota = dir.bytes;
	const again = await SegDisk.open(dir.mount(), opts);
	try {
		const data = new Uint8Array(again.size);
		await again.read(0, [data]);
		assert.equal(h.check(changesIn(data), true), null);
		if (!cut) assert.ok(Buffer.from(data.subarray(0, bytes.length)).equals(bytes));
	} finally {
		again.close();
	}
});
