// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { CorruptDiskError } from "../src/backend.ts";
import { SegDevice } from "../src/device.ts";
import { SegDisk } from "../src/disk.ts";
import { BLOCK, CLUSTER, segName, UNIT, UNIT_BITS } from "../src/format.ts";
import { dataOf } from "./history.ts";
import { all, makeBase, openLayer } from "./layer-tools.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

for (const damage of ["old", "live", "shared", "none"] as const) {
	test("compare disk points with damage to " + damage, async t => {
		const dir = new ModelDir();
		const disk = await SegDisk.open(dir.mount(), { create: true, waitMs: 0 });
		const device = new SegDevice(disk);
		t.after(() => device.close());
		await disk.format({ size: 8 * CLUSTER, segment: 3 * CLUSTER });
		await device.write(0, [dataOf(1, 0, 128)]);
		const first = device.snapshotSeal();
		await first.done;
		const point = await device.retainSnapshotPoint(first.state);
		const saved = { ...first.state, point };
		const old = disk.store.retained.get(saved.gen)!;
		const off = 7 * CLUSTER;
		await device.write(off, [dataOf(damage === "none" ? 2 : 1, off / BLOCK, 16)]);
		const last = device.snapshotSeal();
		await last.done;
		await device.retainSnapshotPoint(last.state);
		const live = disk.store.retained.get(last.state.gen)!;
		if (damage !== "none") {
			const map = damage === "old" ? old : live;
			const loc = Array.from(map.parts())[damage === "shared" ? 0 : 7]!.parts[0]!.loc;
			const file = dir.files.get(segName(loc >>> UNIT_BITS))!;
			file.data[(loc & ((1 << UNIT_BITS) - 1)) * UNIT + 32]! ^= 1;
		}
		const reader = disk.keeper.reader;
		reader.forget();
		const before = reader.reads;
		if (damage === "live" || damage === "shared") {
			await assert.rejects(device.openSnapshotPoint(saved), CorruptDiskError);
		} else {
			assert.equal(await device.openSnapshotPoint(saved), null);
			assert.ok(reader.reads - before <= 2, "read unchanged clusters before rejecting a changed one");
			const buf = new Uint8Array(CLUSTER);
			await device.read(off, [buf]);
			assert.deepEqual(buf, dataOf(damage === "none" ? 2 : 1, off / BLOCK, 16));
		}
		assert.equal(disk.keeper.holds, 0);
		assert.deepEqual(device.snapshotState(), last.state);
	});
}

test("a layer on a pack resumes only with the saved top contents", async () => {
	const { file, flat } = await makeBase(random(70)), dir = new ModelDir();
	const device = new SegDevice(await openLayer(dir, file, { create: true }));
	const data = dataOf(100, 0, 1);
	await device.write(0, [data]);
	flat.set(data);
	const first = device.snapshotSeal();
	await first.done;
	const saved = { ...first.state, point: await device.retainSnapshotPoint(first.state) };
	await device.write(0, [data]);
	await device.flush();
	device.close();
	dir.kill();
	const next = new SegDevice(await openLayer(dir, file));
	try {
		const view = await next.openSnapshotPoint(saved);
		assert.ok(view);
		view.activate();
		view.close();
		assert.equal(next.snapshotState().gen, saved.gen);
		assert.deepEqual(await all(next.disk), flat);
		await next.writeZeroes(0, BLOCK);
		await next.flush();
		assert.equal(await next.openSnapshotPoint(saved), null);
	} finally { next.close(); }
});
