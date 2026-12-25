// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { test } from "node:test";
import { SegDevice } from "../../src/device.ts";
import { BLOCK } from "../history.ts";
import { all, makeBase, openLayer, same } from "../layer-tools.ts";
import { ModelDir } from "../model.ts";
import { random } from "../random.ts";

test("held changes on a file layer survive a cut after the base returns", async () => {
	const { file, flat } = await makeBase(random(71));
	const bytes = file.saved.pack.slice(), index = file.saved.index.slice();
	// Use blocks with data in the base. Dropping a discard would expose it.
	let off = 0;
	while (off + 3 * BLOCK <= flat.length &&
		![0, 1, 2].every(b => flat.subarray(off + b * BLOCK, off + (b + 1) * BLOCK).some(Boolean))) off += BLOCK;
	assert.ok(off + 3 * BLOCK <= flat.length);
	const dir = new ModelDir({ later: true });
	const first = await openLayer(dir, file, { create: true });
	const saved = first.sealLater();
	await saved.done;
	await first.stop();
	const lost = Promise.withResolvers<void>();
	const layer = await openLayer(dir, file, { onLost: () => lost.resolve() });
	const v = new SegDevice(layer), expected = flat.slice();
	const patch = new Uint8Array(512).fill(67);
	try {
		v.hold.begin(256);
		v.hold.locked = true;
		const reads = file.reads, changes = dir.changes;
		file.away = true;
		const write = v.write(off + 512, [patch]);
		const zero = v.writeZeroes(off + 768, 256);
		const discard = v.discard(off + BLOCK, BLOCK);
		const fullZero = v.writeZeroes(off + 2 * BLOCK, BLOCK);
		const batch = Promise.all([write, zero, discard, fullZero, v.flush()]);
		v.hold.end();
		await turn();
		assert.deepEqual([layer.point, file.reads, dir.changes], [saved.point, reads, changes]);
		v.hold.locked = false;
		let complete = false;
		void Promise.resolve(write).then(() => { complete = true; }, () => {});
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([lost.promise, new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("the layer did not report the missing base")), 2000);
			})]);
		} finally {
			clearTimeout(timer);
		}
		assert.equal(complete, false);
		file.away = false;
		layer.attach(await file.open());
		await batch;
		await v.flush();
		expected.set(patch, off + 512);
		expected.fill(0, off + 768, off + 1024);
		expected.fill(0, off + BLOCK, off + 3 * BLOCK);
		same(await all(layer), expected, "after the flush");
		dir.powerCut(() => 0.999);
	} finally {
		v.close();
	}
	const again = await openLayer(dir, file);
	try {
		assert.notDeepEqual(again.point, saved.point);
		same(await all(again), expected, "after the cut");
		assert.ok(Buffer.from(file.saved.pack).equals(bytes));
		assert.ok(Buffer.from(file.saved.index).equals(index));
	} finally {
		again.close();
	}
});
