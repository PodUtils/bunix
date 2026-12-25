// SPDX-License-Identifier: 0BSD
// The first changes of a guest that goes on from a save wait (hold.ts): until
// then the generation of the disk is the one of the save.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../src/device.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const BLOCKS = 256, OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 16 };
const turn = () => new Promise<void>((go) => setTimeout(go, 0));

/** A disk with a save, opened again as at the next visit. */
async function after(): Promise<{ dir: ModelDir; v: SegDevice; gen: number }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, create: true });
	await d.format({ size: BLOCKS * BLOCK, segment: 256 * 1024 });
	const first = new SegDevice(d);
	for (let b = 0; b < BLOCKS; b++) await first.write(b * BLOCK, [dataOf(1, b, 1)]);
	const { state, done } = first.snapshotSeal();
	await done;
	await d.stop();
	d.close();
	return { dir, v: new SegDevice(await SegDisk.open(dir.mount(), OPTS)), gen: state.gen };
}
const read = async (v: SegDevice, b: number) => {
	const to = new Uint8Array(BLOCK);
	await v.read(b * BLOCK, [to]);
	return Buffer.from(to);
};

test("changes wait, are not complete, and leave the generation of the save alone", async () => {
	const { v, gen } = await after(), order: string[] = [];
	v.hold.begin();
	const all = [
		Promise.resolve(v.write(0, [dataOf(2, 0, 1)])).then(() => order.push("write")), Promise.resolve(v.write(0, [dataOf(3, 0, 1)])).then(() => order.push("again")),
		Promise.resolve(v.discard(5 * BLOCK, BLOCK)).then(() => order.push("discard")), Promise.resolve(v.writeZeroes(6 * BLOCK, BLOCK)).then(() => order.push("zeroes")), Promise.resolve(v.flush()).then(() => order.push("flush")),
	];
	await v.disk.maintain(true);
	await turn();
	assert.deepEqual([order, v.snapshotState().gen, v.hold.on], [[], gen, true]);
	assert.deepEqual(await read(v, 0), Buffer.from(dataOf(1, 0, 1)), "a read does not wait");
	v.hold.end();
	// One that comes in this moment does not overtake.
	const late = Promise.resolve(v.write(0, [dataOf(4, 0, 1)]));
	await Promise.all([...all, late]);
	assert.deepEqual(order.sort(), ["again", "discard", "flush", "write", "zeroes"]);
	assert.notEqual(v.snapshotState().gen, gen);
	assert.equal(v.hold.on, false);
	assert.deepEqual(await read(v, 5), Buffer.alloc(BLOCK));
	assert.deepEqual(await read(v, 6), Buffer.alloc(BLOCK));
});

test("a guest with real work does not wait, and nothing passes while the save is promised", async () => {
	const { v, gen } = await after();
	v.hold.begin(3 * BLOCK);
	const w = [0, 1, 2].map((b) => v.write(b * BLOCK, [dataOf(2, b, 1)]));
	await turn();
	assert.equal(v.snapshotState().gen, gen);
	await Promise.all([...w, v.write(3 * BLOCK, [dataOf(2, 3, 1)])]);
	assert.notEqual(v.snapshotState().gen, gen, "the fourth block is too much");

	const b = await after();
	b.v.hold.begin(BLOCK);
	b.v.hold.locked = true;
	const x = [0, 1, 2].map((n) => b.v.write(n * BLOCK, [dataOf(2, n, 1)]));
	b.v.hold.end();
	await turn();
	assert.deepEqual([b.v.snapshotState().gen, b.v.hold.on], [b.gen, true]);
	b.v.hold.locked = false;
	await Promise.all(x);
	assert.notEqual(b.v.snapshotState().gen, b.gen);
	// Without a reason to end, the end of the promise ends nothing.
	const c = await after();
	c.v.hold.begin();
	c.v.hold.locked = true;
	c.v.hold.locked = false;
	assert.equal(c.v.hold.on, true);
});

test("random changes give the same disk with and without a wait", async () => {
	for (let seed = 1; seed <= 40; seed++) {
		const next = random(seed), r = (n: number) => Math.floor(next() * n), { dir, v } = await after(), want = new Map<number, Buffer>();
		v.hold.begin(8 * BLOCK);
		const wait: unknown[] = [];
		for (let i = 2; i < 60; i++) {
			const b = r(BLOCKS), what = r(10);
			if (what < 6) { wait.push(v.write(b * BLOCK, [dataOf(i, b, 1)])); want.set(b, Buffer.from(dataOf(i, b, 1))); }
			else if (what === 6) { wait.push(v.discard(b * BLOCK, BLOCK)); want.set(b, Buffer.alloc(BLOCK)); }
			else if (what === 7) wait.push(v.flush());
			else if (what === 8) await turn();
			else if (r(8) === 0) v.hold.end();
		}
		v.hold.end();
		await Promise.all(wait);
		await v.flush();
		await v.disk.stop();
		v.disk.close();
		const again = new SegDevice(await SegDisk.open(dir.mount(), OPTS));
		for (const [b, data] of want) assert.deepEqual(await read(again, b), data, `seed ${seed}, block ${b}`);
		again.disk.close();
	}
});
