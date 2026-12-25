// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { DiskExistsError } from "../src/backend.ts";
import { copyPoint } from "../src/copy-point.ts";
import { SegDevice } from "../src/device.ts";
import { SegDisk } from "../src/disk.ts";
import { BLOCK } from "../src/format.ts";
import { openDisk } from "../src/home.ts";
import { all, makeBase, openLayer, REF } from "./layer-tools.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

for (const imported of [true, false]) test("copy an older layer after a flush, import point: " + imported, async t => {
	const { file } = await makeBase(random(71)), dir = new ModelDir();
	const live = new SegDevice(await openLayer(dir, file, { create: true }));
	t.after(() => live.close());
	if (!imported) {
		for (const i of [0, 3, 4, 15, 16]) await live.write(i * BLOCK, [new Uint8Array(BLOCK).fill(i + 1)]);
		await live.discard(6 * BLOCK, BLOCK);
	}
	const first = live.snapshotSeal();
	await first.done;
	const saved = { ...first.state, point: await live.retainSnapshotPoint(first.state) };
	const old = await all(live.disk);
	await live.write(0, [new Uint8Array(20 * BLOCK).fill(90)]);
	await live.flush();
	const latest = await all(live.disk);
	assert.notDeepEqual(old, latest);
	const out = new ModelDir();
	const made = await openDisk(out.home(), { ...REF, size: 0, create: true }, {
		make: disk => copyPoint(live.disk.top, saved, disk, REF.machine),
	});
	made.disk.close();
	out.kill();
	const copy = new SegDevice(await openLayer(out, file));
	t.after(() => copy.close());
	assert.deepEqual(copy.snapshotState(), first.state);
	assert.deepEqual(await all(copy.disk), old);
	await copy.writeZeroes(0, BLOCK);
	await copy.flush();
	assert.notDeepEqual(copy.snapshotState(), first.state);
	assert.deepEqual(await all(live.disk), latest);
});

test("a wrong point or a full destination cannot replace live data", async t => {
	const disk = await SegDisk.open(new ModelDir().mount(), { create: true });
	const live = new SegDevice(disk);
	t.after(() => live.close());
	await disk.format({ size: 32 * BLOCK });
	await live.write(0, [new Uint8Array(BLOCK).fill(1)]);
	const first = live.snapshotSeal();
	await first.done;
	const saved = { ...first.state, point: await live.retainSnapshotPoint(first.state) };
	await live.write(0, [new Uint8Array(BLOCK).fill(2)]);
	await live.flush();
	const latest = await all(disk);
	await assert.rejects(copyPoint(disk, saved, disk, "copy"), DiskExistsError);
	const dir = new ModelDir(), out = await SegDisk.open(dir.mount(), { create: true });
	t.after(() => out.close());
	for (const change of [{ point: "absent" }, { identity: "other" }, { gen: 123 }]) {
		await assert.rejects(copyPoint(disk, { ...saved, ...change }, out, "copy"), /saved disk/);
		assert.equal(dir.bytes, 0);
	}
	dir.quota = 8192;
	await assert.rejects(copyPoint(disk, saved, out, "copy"), /no space/);
	assert.equal(out.complete, false);
	out.close();
	dir.kill();
	await assert.rejects(SegDisk.open(dir.mount()), { name: "NoDiskError" });
	assert.equal(disk.keeper.holds, 0);
	assert.deepEqual(await all(disk), latest);
});
