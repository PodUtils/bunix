// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk } from "../../src/disk.ts";
import { ModelDir } from "../model.ts";
import { BLOCK, dataOf } from "../history.ts";

for (const limit of [0, 1, 8]) test("full drive with " + limit + " bad checkpoint reads", async t => {
	const dir = new ModelDir(), blocks = 4096;
	let change = 1001;
	while (Math.imul(change, 0x9e3779b1) >= 0) change++;
	const first = await SegDisk.open(dir.mount(), { create: true, batch: 4 });
	await first.format({ size: blocks * BLOCK, segment: 256 * 1024 });
	for (let b = 0; b < blocks; b += 16) await first.write(b * BLOCK, [dataOf(change, b, 16)]);
	await first.stop();
	dir.kill();
	let errors = 0, waits = 0, faults = 0, bodyWrites = 0;
	const disk = await SegDisk.open(dir.mount(), {
		batch: 4, onEvent(e) { if (e.type === "error") errors++; },
		delay: async () => { waits++; dir.quota = Infinity; },
	});
	t.after(() => disk.close());
	await disk.discard(0, blocks / 2 * BLOCK);
	await disk.flush();
	assert.ok(disk.keeper.collector.dead().length);
	dir.quota = dir.bytes;
	for (const file of disk.keeper.files.ckpts) {
		const read = file.read.bind(file), write = file.write.bind(file);
		file.read = (buf, pos) => {
			const n = read(buf, pos);
			if (n && pos.at === BLOCK && faults < limit) {
				buf[0]! ^= 1;
				faults++;
			}
			return n;
		};
		file.write = (buf, pos) => {
			if (pos.at === BLOCK) bodyWrites++;
			return write(buf, pos);
		};
	}
	for (let b = 0; b < blocks / 2; b += 16) {
		await disk.write(b * BLOCK, [dataOf(change, b, 16)]);
		if (disk.info().reclaimed) break;
	}
	await disk.flush();
	const got = new Uint8Array(BLOCK);
	await disk.read(0, [got]);
	assert.deepEqual(got, dataOf(change, 0, 1));
	console.log({ limit, faults, errors, waits, bodyWrites, reclaimed: disk.info().reclaimed });
	assert.ok(disk.info().reclaimed);
	assert.equal(faults, limit);
	assert.ok(errors <= 2 || waits > 0, "space recovery repeats checkpoint failures without waiting");
});
