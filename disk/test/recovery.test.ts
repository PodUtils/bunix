// SPDX-License-Identifier: 0BSD
// Recovery: what a disk has after each kind of stop and damage.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { segName } from "../src/format.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, SIZE = 256 * BLOCK, SEGMENT = 256 * K;
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 8 }, NEW: DiskOptions = { ...OPTS, create: true };

async function fresh(o: DiskOptions = OPTS): Promise<{ dir: ModelDir; d: SegDisk }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...o, create: true });
	await d.format({ size: SIZE, segment: SEGMENT });
	return { dir, d };
}

/** The change number of each block. */
async function contents(d: SegDisk): Promise<number[]> {
	const all = new Uint8Array(d.size);
	await d.read(0, [all]);
	const c = changesIn(all);
	return Array.from({ length: c.length / 8 }, (_, b) => (c.subarray(b * 8, b * 8 + 8).every((x) => x === c[b * 8]) ? c[b * 8]! : -1));
}

const put = (d: SegDisk, op: number, first: number, count = 1) => d.write(first * BLOCK, [dataOf(op, first, count)]);

/** Where the log ends. */
const tail = (d: SegDisk) => ({ name: segName(d.store.log.seg), at: d.store.log.pos });

test("a stop of each kind keeps the flushed writes", async (t) => {
	const cases: [string, (dir: ModelDir, d: SegDisk) => Promise<void> | void, number[], boolean][] = [
		// name, how the session ends, the possible changes in block 1, whether the log is replayed
		["stop", (_, d) => d.stop(), [3], false],
		["close", (_, d) => d.close(), [3], true],
		["kill", (dir) => dir.kill(), [2], true],
		["power cut", (dir) => dir.powerCut(random(5)), [2], true],
	];
	for (const [name, end, want, replayed] of cases) await t.test(name, async () => {
		const { dir, d } = await fresh();
		await put(d, 1, 0);
		await put(d, 2, 1);
		await d.flush();
		await put(d, 3, 1);
		await end(dir, d);
		dir.kill();
		const again = await SegDisk.open(dir.mount(), OPTS), c = await contents(again);
		assert.equal(c[0], 1);
		assert.ok(want.includes(c[1]!), `block 1 has change ${c[1]}`);
		assert.equal(again.recovery!.records > 0, replayed);
		// A second start without a write finds the same.
		again.close();
		assert.deepEqual(await contents(await SegDisk.open(dir.mount(), OPTS)), c);
	});
});

test("a torn tail: the records before the damage stay, the rest goes", async (t) => {
	for (const back of [1, 40, 64, 65, 200, 4000]) await t.test(`damage ${back} bytes before the end`, async () => {
		const { dir, d } = await fresh();
		const ends: number[] = [];
		for (let i = 0; i < 20; i++) {
			await put(d, i + 1, i);
			ends.push(tail(d).at);
		}
		await d.flush();
		const { name, at } = tail(d);
		/** The records that end before the damaged byte. The damage can also be in the padding of its record, which has no checksum. */
		const before = ends.filter((e) => e <= at - back).length;
		dir.kill();
		dir.damage(name, at - back);
		const again = await SegDisk.open(dir.mount(), OPTS), c = (await contents(again)).slice(0, 20);
		const n = c.findIndex((x) => x === 0) < 0 ? 20 : c.indexOf(0);
		assert.deepEqual(c, Array.from({ length: 20 }, (_, i) => (i < n ? i + 1 : 0)), "it is not a prefix of the log");
		assert.ok(n === before || n === 20 && back < 64, `${n} records stay, ${before} are before the damage`);
		// New writes go after the good part, and the damaged records never come back.
		await put(again, 100, 50);
		await again.flush();
		dir.kill();
		const last = await contents(await SegDisk.open(dir.mount(), OPTS));
		assert.deepEqual(last.slice(0, 20), c);
		assert.equal(last[50], 100);
	});
});

test("records of a lost session never come back", async () => {
	const noise = (seed: number): Uint8Array => {
		const r = random(seed);
		return new Uint8Array(BLOCK).map(() => r() * 256);
	};
	const block = async (d: SegDisk, b: number): Promise<Uint8Array> => {
		const out = new Uint8Array(BLOCK);
		await d.read(b * BLOCK, [out]);
		return out;
	};
	const { dir, d } = await fresh();
	await d.write(0, [noise(1)]);
	await d.flush();
	const { name, at } = tail(d);
	dir.kill();
	// Session 2 writes an EPOCH record and two records. A cut keeps all but the EPOCH, so the session is void.
	const b = await SegDisk.open(dir.mount(), OPTS);
	await b.write(BLOCK, [noise(2)]);
	await b.write(2 * BLOCK, [noise(3)]);
	await b.flush();
	dir.kill();
	dir.damage(name, at + 8);
	// Session 3 cuts the void records off, but this truncate never reaches the medium.
	const host = dir.mount(), open = host.open;
	host.open = async (n, create) => Object.assign(await open(n, create), n === name ? { truncate: () => {} } : {});
	const c = await SegDisk.open(host, OPTS), zero = new Uint8Array(BLOCK);
	assert.deepEqual([await block(c, 1), await block(c, 2)], [zero, zero]);
	// It writes an EPOCH and one record of the same length. The second record of session 2 is directly behind it, with the correct sequence number.
	await c.write(BLOCK, [noise(4)]);
	c.store.drain(c.store.log);
	assert.equal(tail(c).name, name);
	dir.kill();
	const e = await SegDisk.open(dir.mount(), OPTS);
	assert.deepEqual(await block(e, 0), noise(1));
	assert.deepEqual(await block(e, 1), noise(4));
	assert.deepEqual(await block(e, 2), zero, "a record of the void session is there again");
});

test("damaged checkpoints", async (t) => {
	const cases: [string, number[], number[], boolean][] = [
		// name, offsets of the damage in the newer file, in the older file, whether the disk opens
		["the newer header", [20], [], true],
		["the newer content", [4096 + 40], [], true],
		["the older one", [], [20], true],
		["both", [20], [20], false],
	];
	for (const [name, newer, older, opens] of cases) await t.test(name, async () => {
		const { dir, d } = await fresh();
		for (let i = 0; i < 60; i++) {
			await put(d, i + 1, i % 30);
			if (i % 20 === 19) await d.keeper.checkpoint();
			if (i === 45) await d.maintain(true);
		}
		await d.flush();
		const want = await contents(d), { slot } = d.keeper.ckpt, files = ["ckpt-a", "ckpt-b"];
		dir.kill();
		for (const at of newer) dir.damage(files[slot]!, at);
		for (const at of older) dir.damage(files[1 - slot]!, at);
		if (!opens) {
			await assert.rejects(SegDisk.open(dir.mount(), OPTS), { name: "CorruptDiskError" });
			return;
		}
		const again = await SegDisk.open(dir.mount(), OPTS);
		assert.deepEqual(await contents(again), want);
		assert.equal(again.recovery!.slot === slot, newer.length === 0);
	});
});

test("damaged superblocks", async (t) => {
	for (const [name, slots, opens] of [["slot 0", [0], true], ["slot 1", [1], true], ["both", [0, 1], false]] as const) await t.test(name, async () => {
		const { dir, d } = await fresh();
		await put(d, 1, 0);
		await d.stop();
		for (const s of slots) dir.damage("super", s * 4096 + 30);
		if (opens) {
			assert.equal((await contents(await SegDisk.open(dir.mount(), OPTS)))[0], 1);
			return;
		}
		// Nobody may format this disk by mistake.
		await assert.rejects(SegDisk.open(dir.mount(), { ...OPTS, create: true }), { name: "CorruptDiskError" });
	});
});

test("damaged data is an error for the reader, never wrong data", async () => {
	const { dir, d } = await fresh();
	await put(d, 1, 0, 16);
	const { name, at } = tail(d);
	await put(d, 3, 32, 16);
	await d.stop();
	dir.damage(name, at + 100);
	const again = await SegDisk.open(dir.mount(), OPTS), b = new Uint8Array(BLOCK);
	await again.read(0, [b]);
	await assert.rejects(async () => again.read(32 * BLOCK, [b]), { name: "CorruptDiskError" });
	// The disk still works for the other blocks.
	await put(again, 4, 32, 16);
	await again.read(32 * BLOCK, [b]);
	assert.equal(changesIn(b, 32)[0], 4);
});

test("a missing segment file: an error if it has data; if not, the pool makes it when it needs more files", async () => {
	const { dir, d } = await fresh();
	await put(d, 1, 0);
	await d.stop();
	const be = dir.mount(), sizes = await Promise.all((await be.list()).filter((n) => n.startsWith("seg-")).map(async (n) => [n, await be.size(n)] as const));
	const empty = sizes.find(([, n]) => !n)![0], full = sizes.find(([, n]) => n)![0];
	await be.remove(empty);
	const again = await SegDisk.open(dir.mount(), OPTS);
	assert.equal((await contents(again))[0], 1);
	assert.ok(!(await be.list()).includes(empty));
	await again.store.segs.extend(1);
	assert.ok((await be.list()).includes(empty));
	assert.equal(again.store.segs.absent.size, 0);
	again.close();
	await be.remove(full);
	await assert.rejects(SegDisk.open(dir.mount(), OPTS), { name: "CorruptDiskError", message: new RegExp(`missing: ${Number(full.slice(4))}$`) });
});

test("a cut during the first format gives no disk or a complete one", async () => {
	for (let cut = 1; ; cut++) {
		const dir = new ModelDir(), r = random(cut);
		dir.cutAt = cut;
		let done = false;
		try {
			const d = await SegDisk.open(dir.mount(), NEW);
			await d.format({ size: SIZE, segment: SEGMENT });
			done = true;
		} catch (e) {
			assert.equal((e as Error).name, "PowerCut");
		}
		if (done) {
			assert.ok(cut > 20);
			return;
		}
		dir.powerCut(r);
		const d = await SegDisk.open(dir.mount(), NEW);
		if (!d.complete) await d.format({ size: SIZE, segment: SEGMENT });
		assert.ok((await contents(d)).every((x) => !x));
	}
});

test("a cut during a new format never shows a part of the old content", async () => {
	for (let cut = 1; ; cut++) {
		const { dir, d } = await fresh();
		for (let i = 0; i < 40; i++) await put(d, i + 1, i);
		await d.flush();
		dir.cutAt = dir.calls + cut;
		let done = false;
		try {
			await d.format({ size: SIZE, segment: SEGMENT });
			done = true;
		} catch (e) {
			assert.equal((e as Error).name, "PowerCut");
		}
		if (done) return;
		dir.powerCut(random(cut));
		const again = await SegDisk.open(dir.mount(), NEW);
		if (!again.complete) continue;
		const c = await contents(again);
		assert.ok(c.every((x) => !x) || c.every((x, b) => x === (b < 40 ? b + 1 : 0)), `cut ${cut}: a mixture`);
	}
});

test("one owner: a second opener gets an error, and can open after the first one closes", async () => {
	const { dir, d } = await fresh(), be = dir.mount();
	await assert.rejects(SegDisk.open(be, OPTS), { name: "DiskInUseError" });
	setTimeout(() => d.close(), 80);
	const b = await SegDisk.open(be, { ...OPTS, waitMs: 2000 });
	assert.ok(b.complete);
});
