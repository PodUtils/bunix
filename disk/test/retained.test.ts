// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk } from "../src/disk.ts";
import { CLUSTER, segName } from "../src/format.ts";
import { fix } from "../src/moment.ts";
import { RetainedMap } from "../src/retained.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";

const opts = { waitMs: 0, batch: 4 };

test("a retained map survives collection and restart and stays out of exports", async () => {
	const dir = new ModelDir();
	let d = await SegDisk.open(dir.mount(), { ...opts, create: true });
	try {
		await d.format({ size: 512 * BLOCK, segment: 2 * CLUSTER });
		const maps = new Map<number, RetainedMap>();
		for (const n of [1, 2]) {
			if (n === 2) await d.write(0, [dataOf(1, 0, 512)]);
			const { gen } = d.seal();
			const map = RetainedMap.copy(d.store.map);
			maps.set(gen, map);
			d.store.retained.set(gen, map);
			await d.keeper.checkpoint();
			d.keeper.secure();
		}
		const old = Array.from(maps.values())[1]!;
		assert.ok(old.segments.size > 2);
		await d.discard(0, d.size);
		await d.write(0, [dataOf(2, 0, 1)]);
		await d.flush();
		dir.powerCut(() => 0);
		d.close();
		d = await SegDisk.open(dir.mount(), opts);
		for (let i = 0; i < 3; i++) await d.maintain(true);
		const live = await fix(d);
		try {
			assert.deepEqual(d.store.retained, maps);
			assert.deepEqual(Array.from(live.parts(), p => p.c), [0]);
			for (const { c, parts } of old.parts()) {
				const out = new Uint8Array(CLUSTER);
				assert.equal(await live.read(c, parts, out), 65535);
				assert.deepEqual(out, dataOf(1, c * 16, 16));
			}
		} finally { live.end(); }
		const first = Array.from(old.segments)[0]!;
		assert.ok(dir.files.get(segName(first))!.size);
		d.store.retained.clear();
		await d.maintain(true);
		assert.equal(dir.files.get(segName(first))!.size, 0);
	} finally { d.close(); }
});
