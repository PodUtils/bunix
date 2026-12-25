// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk } from "../src/disk.ts";
import { newRefs } from "../src/map.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

for (const cut of ["kill", "power"]) test(cut + " keeps a flushed write after a stale checkpoint entry", async t => {
	const dir = new ModelDir();
	const disk = await SegDisk.open(dir.mount(), { create: true });
	t.after(() => disk.close());
	await disk.format({ size: 32 * BLOCK });
	await disk.write(0, [dataOf(1, 0, 1)]);
	await disk.flush();
	await disk.keeper.checkpoint();
	const { map } = disk.store, old = newRefs();
	assert.equal(map.lookup(0, old), 1);

	const expected = dataOf(2, 0, 1);
	await disk.write(0, [expected]);
	await disk.flush();
	const lookup = map.lookup.bind(map);
	// Give the writer a real older record once. Its bytes and checksum are valid.
	let planted = false;
	map.lookup = (key, out) => {
		const count = lookup(key, out);
		Object.assign(out[0]!, old[0]!);
		planted = true;
		map.lookup = lookup;
		return count;
	};
	let error: unknown;
	try {
		await disk.keeper.checkpoint();
		disk.keeper.secure();
	} catch (e) { error = e; }
	assert.ok(planted);
	if (cut === "kill") dir.kill();
	else dir.powerCut(random(613));
	disk.close();
	const next = await SegDisk.open(dir.mount());
	t.after(() => next.close());
	const got = new Uint8Array(BLOCK);
	await next.read(0, [got]);
	assert.ok(got.every((byte, i) => byte === expected[i]), "restart lost the flushed write");
	assert.match(String(error), /checkpoint/);
});
