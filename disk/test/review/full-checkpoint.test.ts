// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, changesIn, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";

for (const fault of [false, true]) test("space recovery limits repeated checkpoint errors: " + fault, async t => {
	const dir = new ModelDir();
	let reports = 0, stalled = 0, attempts = 0;
	const waitsAtRead: number[] = [];
	const disk = await SegDisk.open(dir.mount(), {
		create: true, batch: 4, waitMs: 0,
		onEvent(e) {
			if (e.type === "space" && e.state === "stalled") stalled++;
			if (e.type === "error") reports++;
		},
		delay: async () => { dir.quota = Infinity; },
	});
	t.after(() => disk.close());
	await disk.format({ size: 2048 * BLOCK, segment: 256 * 1024 });
	const op = 1;
	for (let b = 0; b < 512; b += 16) await disk.write(b * BLOCK, [dataOf(op, b, 16)]);
	await disk.flush();
	await disk.discard(0, 384 * BLOCK);
	await disk.flush();
	assert.ok(disk.keeper.collector.dead().length);
	const previous = disk.keeper.ckpt.id;
	for (const f of disk.keeper.files.ckpts) {
		const read = f.read.bind(f);
		f.read = (buf, p) => {
			const n = read(buf, p);
			if (p.at === BLOCK && n && disk.space !== "ok" && disk.keeper.ckpt.id === previous) {
				attempts++;
					waitsAtRead.push(stalled);
				// Remove the fault on attempt nine so the test can inspect the disk.
				if (fault && attempts <= 8) buf[0]! ^= 1;
			}
			return n;
		};
	}
	dir.quota = dir.bytes + 256 * 1024;
	for (let b = 512; b < 1280; b += 16) await disk.write(b * BLOCK, [dataOf(op, b, 16)]);
	await disk.flush();
	const got = new Uint8Array(BLOCK);
	await disk.read(512 * BLOCK, [got]);
	assert.equal(changesIn(got, 512)[0], op);
	t.diagnostic(JSON.stringify({ fault, attempts, reports, waitsAtRead }));
	assert.ok(attempts > 0, "the test did not reach a full-drive checkpoint");
	assert.ok(reports <= 2 || waitsAtRead.some(n => n > waitsAtRead[0]!), "space recovery rewrote the checkpoint without a wait");
});
