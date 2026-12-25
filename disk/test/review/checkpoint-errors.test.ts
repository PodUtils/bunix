// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk } from "../../src/disk.ts";
import { exportDisk } from "../../src/image.ts";
import { BLOCK, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";

for (const path of ["idle", "write"]) test(`checkpoint read error during ${path}`, async t => {
	const dir = new ModelDir(), events: string[] = [];
	const disk = await SegDisk.open(dir.mount(), { create: true, ckptBytes: 16384, onEvent: e => {
		if (e.type === "error") events.push(e.error.message);
	} });
	t.after(() => disk.close());
	await disk.format({ size: 256 * BLOCK });
	// Each 4-block write uses a new cluster. The caller decides when maintenance runs.
	for (let k = 0; k < 16; k++) {
		await disk.write(16 * k * BLOCK, [dataOf(1, 16 * k, 4)]);
		if (path === "idle" ? disk.store.sinceCkpt > disk.keeper.ckpt.size * 2 : disk.keeper.due) break;
	}
	await disk.flush();
	const file = disk.keeper.files.ckpts[1 - disk.keeper.ckpt.slot]!, read = file.read.bind(file);
	let faults = 0;
	file.read = (buf, opts) => {
		const n = read(buf, opts);
		if (opts.at === 4096 && n > 0) {
			buf[0] = buf[0]! ^ 1;
			faults++;
		}
		return n;
	};
	const changed = dataOf(2, 0, 1);
	if (path === "idle") {
		await disk.maintain(true);
		assert.equal(disk.failed, null);
		assert.equal(disk.keeper.due, false);
		await disk.write(0, [changed]);
		await disk.flush();
	} else {
		assert.equal(disk.keeper.due, true);
		await assert.rejects(async () => disk.write(0, [changed]), /checkpoint/);
		await assert.rejects(async () => disk.flush(), /checkpoint/);
	}
	assert.equal(faults, 1);
	assert.equal(events.length, 1);
	const expected = path === "idle" ? changed : dataOf(1, 0, 1);
	const got = new Uint8Array(BLOCK);
	await disk.read(0, [got]);
	assert.deepEqual(got, expected);
	const copy = () => exportDisk(disk, { format: "pack" }).pipeTo(new WritableStream());
	await assert.rejects(copy(), /checkpoint/);
	file.read = read;
	await copy();
	dir.kill();
	disk.close();
	const next = await SegDisk.open(dir.mount());
	t.after(() => next.close());
	await next.read(0, [got]);
	assert.deepEqual(got, expected);
});
