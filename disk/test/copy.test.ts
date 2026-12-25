// SPDX-License-Identifier: 0BSD
// Copies: an export while the guest writes, the identity of a copy, and
// what an import and an open refuse.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../src/device.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { CLUSTER } from "../src/format.ts";
import { exportDisk, importDisk } from "../src/image.ts";
import { checkImage } from "../src/pack.ts";
import { nextGen, type Point } from "../src/super.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, BLOCKS = 512, SIZE = BLOCKS * BLOCK, SEGMENT = 192 * K;
/** More of them: SEEDS=1000 node --test ... */
const SEEDS = Number(process.env.SEEDS ?? 24);
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 6, ckptBytes: 96 * K };

async function make(): Promise<{ dir: ModelDir; d: SegDisk }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, create: true });
	await d.format({ size: SIZE, segment: SEGMENT, machine: "first" });
	return { dir, d };
}

async function all(d: SegDisk): Promise<Uint8Array> {
	const b = new Uint8Array(d.size);
	await d.read(0, [b]);
	return b;
}

/** All of a stream. `slow` runs after each piece, as a slow receiver. */
async function collect(s: ReadableStream<Uint8Array>, slow?: () => Promise<void>): Promise<Uint8Array<ArrayBuffer>> {
	const parts: Uint8Array[] = [];
	for await (const p of s as unknown as AsyncIterable<Uint8Array>) {
		parts.push(p);
		await slow?.();
	}
	return new Uint8Array(Buffer.concat(parts));
}

const stream = (b: Uint8Array<ArrayBuffer>) => new Blob([b]).stream() as ReadableStream<Uint8Array>;

/** A new disk with the content of an image. */
async function copy(image: Uint8Array<ArrayBuffer>, machine: string, size?: number): Promise<{ dir: ModelDir; d: SegDisk }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, create: true });
	await importDisk(d, stream(image), { machine, segment: SEGMENT, ...(size ? { size } : {}) });
	return { dir, d };
}

test("an export has one point in time, while writes, discards and the collector run", async () => {
	let during = 0;
	for (let seed = 1; seed <= SEEDS; seed++) {
		const r = random(seed), { d } = await make(), format = seed % 2 ? "pack" : "raw", tick = () => new Promise<void>((f) => setImmediate(f));
		/** What the disk has, and the request in progress: the export can have a part of it. */
		const flat = new Uint8Array(SIZE);
		let open: { at: number; data: Uint8Array } | null = null, op = 0, stop = false, writes = 0;
		const step = async () => {
			const n = 1 + Math.floor(r() * 40), first = Math.floor(r() * (BLOCKS - n)), zero = r() < 0.2, data = zero ? new Uint8Array(n * BLOCK) : dataOf(++op, first, n);
			open = { at: first * BLOCK, data };
			await (zero ? d.discard(open.at, data.length) : d.write(open.at, [data]));
			flat.set(data, open.at);
			open = null;
			writes++;
			if (r() < 0.1) await d.flush();
			if (r() < 0.1) await d.maintain(true, tick);
			if (r() < 0.05) await d.keeper.checkpoint();
		};
		for (let i = 0; i < 60; i++) await step();
		const guest = (async () => { while (!stop) { await step(); if (r() < 0.3) await tick(); } })();
		await tick();
		let then: { flat: Uint8Array; open: { at: number; data: Uint8Array } | null; point: Point; writes: number } | null = null;
		const image = await collect(exportDisk(d, { format, onPoint: (point) => { then = { flat: flat.slice(), open, point, writes }; } }), async () => { for (let i = 0; i < 6; i++) await tick(); });
		stop = true;
		await guest;
		const at = then!, { d: e } = await copy(image, "second", format === "raw" ? SIZE : undefined), got = await all(e);
		during += writes - at.writes;
		for (let b = 0; b < SIZE; b += BLOCK) {
			const g = got.subarray(b, b + BLOCK), inside = at.open && b >= at.open.at && b < at.open.at + at.open.data.length;
			if (!Buffer.compare(g, at.flat.subarray(b, b + BLOCK))) continue;
			assert.ok(inside && !Buffer.compare(g, at.open!.data.subarray(b - at.open!.at, b - at.open!.at + BLOCK)), `seed ${seed}, ${format}: block ${b / BLOCK} is not from the point of the export`);
		}
		// The point names this content only: the next write got a new generation.
		if (writes > at.writes + 1) assert.ok(d.super.gen > at.point.gen);
		if (format === "pack") assert.deepEqual(e.super.parent, at.point);
		assert.equal(d.failed, null);
	}
	assert.ok(during > SEEDS * 10, `only ${during} writes during the exports`);
});

test("each copy has its own identity, and a machine snapshot of the parent starts on it until its first write", async () => {
	const { dir, d } = await make(), state = (x: SegDisk) => new SegDevice(x).snapshotState(), id = (x: SegDisk) => `${state(x).identity} ${state(x).gen}`;
	await d.write(0, [dataOf(1, 0, 4)]);
	const { state: snapshot } = new SegDevice(d).snapshotSeal(), saved = `${snapshot.identity} ${snapshot.gen}`, image = await collect(exportDisk(d));
	assert.equal(id(d), saved, "an export of an idle disk changes nothing");
	const a = await copy(image, "a"), b = await copy(image, "b");
	assert.equal(new Set([d.super.id, a.d.super.id, b.d.super.id]).size, 3);
	assert.equal(new Set([d.super.uid, a.d.super.uid, b.d.super.uid]).size, 3);
	const parent = { id: d.super.id, gen: d.super.gen };
	assert.deepEqual([a.d.super.parent, a.d.super.machine, b.d.super.machine], [parent, "a", "b"]);
	assert.deepEqual([id(a.d), id(b.d)], [saved, saved]);
	// A guest knows the size of its disk: a larger disk is not the one of the snapshot.
	const larger = await copy(image, "c", 2 * SIZE);
	assert.notEqual(id(larger.d), saved);
	const grown = await make(), before = (new SegDevice(grown.d).snapshotSeal(), id(grown.d));
	grown.d.grow(2 * SIZE);
	assert.notEqual(id(grown.d), before);
	assert.ok(grown.d.point.gen > 0);
	// Also after a restart without a write.
	await a.d.stop();
	const c = await SegDisk.open(a.dir.mount(), OPTS);
	assert.equal(id(c), saved);
	// The same count of generations in all three, with different content.
	for (const [i, x] of [c, b.d, d].entries()) await x.write(0, [dataOf(10 + i, 0, 1)]);
	assert.equal(new Set([id(c), id(b.d), id(d), saved]).size, 4);
	await c.stop();
	const e = await SegDisk.open(a.dir.mount(), OPTS);
	assert.notEqual(id(e), saved);
	assert.deepEqual(e.super.parent, parent, "the parent stays known");
	dir.kill();
});

test("the same files on two computers: a machine snapshot of one is not for the other", async () => {
	const { dir, d } = await make(), points: Point[] = [];
	await d.write(0, [dataOf(1, 0, 4)]);
	await d.stop();
	for (const op of [2, 3]) {
		const other = new ModelDir();
		other.load(dir.dump());
		const x = await SegDisk.open(other.mount(), OPTS);
		await x.write(0, [dataOf(op, 0, 1)]);
		points.push(x.seal());
	}
	assert.equal(points[0]!.id, points[1]!.id);
	assert.notEqual(points[0]!.gen, points[1]!.gen);
});

test("a disk without more numbers says so, and what it has stays readable", async () => {
	const { dir, d } = await make();
	await d.write(0, [dataOf(1, 0, 4)]);
	await d.flush();
	d.keeper.ckpt.id = 2 ** 31 - 3;
	await d.keeper.checkpoint();
	await assert.rejects(d.keeper.checkpoint(), /no more numbers/);
	assert.throws(() => nextGen(2 ** 53 - 1), /no more write generations/);
	d.close();
	const again = await SegDisk.open(dir.mount(), OPTS);
	assert.equal(again.recovery!.id, 2 ** 31 - 2);
	assert.equal(Buffer.compare((await all(again)).subarray(0, 4 * BLOCK), dataOf(1, 0, 4)), 0);
});

test("an import never goes over a disk, and a newer or damaged image changes nothing", async () => {
	const { d } = await make();
	await d.write(0, [dataOf(1, 0, 4)]);
	const image = await collect(exportDisk(d)), before = await all(d);
	await assert.rejects(importDisk(d, stream(image)), { name: "DiskExistsError" });
	assert.deepEqual(await all(d), before);
	const words = (at: number, v: number): Uint8Array<ArrayBuffer> => {
		const b = image.slice(), dv = new DataView(b.buffer), c = d.codec, n = 64 + dv.getUint32(24, true);
		dv.setUint32(at, v, true);
		c.u8.set(b.subarray(0, n), c.buffers[2]!);
		dv.setUint32(8, c.hash(c.buffers[2]! + 12, n - 12, 0x7061636b), true);
		return b;
	};
	for (const [bad, name] of [[words(12, 2), "UnsupportedDiskError"], [words(16, 1), "UnsupportedDiskError"], [image.map((x, i) => (i === 70 ? x ^ 1 : x)), "CorruptDiskError"], [image.slice(0, 66), "CorruptDiskError"]] as const) {
		const dir = new ModelDir(), x = await SegDisk.open(dir.mount(), { ...OPTS, create: true });
		dir.changes = 0;
		await assert.rejects(importDisk(x, stream(bad)), { name });
		assert.equal(dir.changes, 0);
	}
});

test("the export works on a full host, while the writes of the guest wait", async () => {
	for (let seed = 1; seed <= 12; seed++) {
		const r = random(seed), dir = new ModelDir(), flat = new Uint8Array(SIZE);
		let state = "ok", stop = false, asked = 0;
		const d = await SegDisk.open(dir.mount(), { ...OPTS, create: true, onEvent: (e) => { if (e.type === "space") state = e.state; }, delay: () => new Promise((f) => setTimeout(f, 2)) });
		await d.format({ size: SIZE, segment: SEGMENT });
		dir.quota = dir.bytes + Math.floor((2 + 3 * r()) * SEGMENT);
		let open: { at: number; data: Uint8Array } | null = null;
		const guest = (async () => {
			while (!stop) {
				const n = 1 + Math.floor(r() * 16), first = Math.floor(r() * (BLOCKS - n));
				open = { at: first * BLOCK, data: dataOf(++asked, first, n) };
				await d.write(open.at, [open.data]);
				flat.set(open.data, open.at);
			}
		})();
		try {
			for (let i = 0; i < 5000 && state !== "stalled"; i++) await new Promise((f) => setTimeout(f, 1));
			assert.equal(state, "stalled", `seed ${seed}: ${asked} writes and no stall`);
			let then: { flat: Uint8Array; wait: { at: number; data: Uint8Array } } | null = null;
			// The collector can find space during the export, and then the guest goes on.
			const image = await collect(exportDisk(d, { onPoint: () => { then = { flat: flat.slice(), wait: open! }; } }));
			const { d: e } = await copy(image, "rescue"), got = await all(e), { flat: now, wait } = then!;
			for (let b = 0; b < SIZE; b += BLOCK) {
				const g = got.subarray(b, b + BLOCK), inside = b >= wait.at && b < wait.at + wait.data.length;
				assert.ok(!Buffer.compare(g, now.subarray(b, b + BLOCK)) || inside && !Buffer.compare(g, wait.data.subarray(b - wait.at, b - wait.at + BLOCK)), `seed ${seed}: block ${b / BLOCK} is wrong`);
			}
		} finally {
			stop = true;
			dir.quota = Infinity;
			d.retry();
			await guest;
		}
		assert.equal(d.failed, null);
	}
});

// The host lost more space than the first part of the reserve gives back.
for (const [what, less] of [["one part", 0], ["both parts", SEGMENT + BLOCK]] as const) test(`a machine snapshot on a full host uses the reserve: ${what}`, async () => {
	const { dir, d } = await make(), v = new SegDevice(d);
	for (let i = 0; i < 40; i++) await d.write(i * 4 * BLOCK, [dataOf(i + 1, i * 4, 4)]);
	const want = await all(d);
	// The head has its full length in the files. Without it, the end of the log needs space.
	const head = d.store.log.file!;
	head.truncate(d.store.log.base);
	dir.quota = dir.bytes - less;
	assert.throws(() => d.seal(), { name: "QuotaExceededError" });
	const { state, done } = v.snapshotSeal();
	await done;
	assert.deepEqual(state, v.snapshotState());
	dir.quota = Infinity;
	dir.powerCut(random(3));
	const e = await SegDisk.open(dir.mount(), OPTS);
	assert.deepEqual(new SegDevice(e).snapshotState(), state);
	assert.ok(!Buffer.compare(await all(e), want));
});

test("a record of a different image, or of a later state, is damage", async () => {
	const { d } = await make(), out: Uint8Array<ArrayBuffer>[] = [];
	for (let op = 1; op <= 2; op++) {
		for (let c = 0; c < 4; c++) await d.write(c * CLUSTER, [crypto.getRandomValues(new Uint8Array(BLOCK))]);
		await d.flush();
		out.push(await collect(exportDisk(d)));
	}
	// The headers can have different lengths: a generation has 8 digits or more.
	const [a, b] = out as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>], len = 4160;
	const first = (x: Uint8Array<ArrayBuffer>) => 64 + new DataView(x.buffer).getUint32(24, true);
	for (const x of [a, b]) {
		assert.equal(x.length, first(x) + 4 * len + 64);
		await checkImage(stream(x));
	}
	a.set(b.subarray(first(b) + len, first(b) + 2 * len), first(a) + len);
	await assert.rejects(checkImage(stream(a)), { name: "CorruptDiskError" });
});

test("a part of an image is never taken for a raw image", async () => {
	const { d } = await make();
	await d.write(0, [dataOf(1, 0, 4)]);
	const image = await collect(exportDisk(d));
	for (const n of [1, 7, 8, 63, 64, 100, image.length - 1]) {
		const to = await SegDisk.open(new ModelDir().mount(), { batch: 4, waitMs: 0, create: true });
		await assert.rejects(importDisk(to, stream(image.slice(0, n)), { size: d.size }), { name: "CorruptDiskError" }, `${n} bytes`);
		assert.ok(!to.complete);
		to.close();
	}
});

test("a failed generation write prevents a seal and preserves the last flushed block", async () => {
	for (const slot of [1, 2]) {
		const { dir, d } = await make(), device = new SegDevice(d);
		const before = dataOf(1, 0, 1), after = dataOf(2, 0, 1);
		await device.write(0, [before]);
		await device.flush();
		await device.snapshotSeal().done;

		const file = d.store.superFile, flush = file.flush.bind(file);
		const error = new Error("generation flush failed");
		let flushes = 0;
		file.flush = () => {
			if (++flushes === slot) throw error;
			flush();
		};
		await assert.rejects(async () => device.write(0, [after]), e => e === error);
		assert.equal(d.failed, error);
		assert.throws(() => device.snapshotState(), e => e === error);
		await assert.rejects(async () => device.snapshotSeal().done, e => e === error);
		device.close();
		dir.powerCut(random(1));
		const next = await SegDisk.open(dir.mount(), OPTS), block = new Uint8Array(BLOCK);
		await next.read(0, [block]);
		assert.deepEqual(block, before);
		next.close();
	}
});
