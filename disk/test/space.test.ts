// SPDX-License-Identifier: 0BSD
// Space, flushes, and requests with difficult limits.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import type { DiskEvent } from "../src/keeper.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, SEGMENT = 256 * K, BLOCKS = 1024;
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 16 };

async function fresh(o: DiskOptions = {}, blocks = BLOCKS): Promise<{ dir: ModelDir; d: SegDisk }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, ...o, create: true });
	await d.format({ size: blocks * BLOCK, segment: SEGMENT });
	return { dir, d };
}

/** A change number whose data does not compress (dense), near n. */
const dense = (n: number): number => {
	let op = n * 1000 + 1;
	while (Math.imul(op, 0x9e3779b1) >= 0) op++;
	return op;
};

const settle = async (d: SegDisk) => { while (await d.maintain(true)); };

test("the files grow with the data and shrink after a discard", async () => {
	const { dir, d } = await fresh(), empty = dir.bytes;
	for (let b = 0; b < BLOCKS; b += 16) await d.write(b * BLOCK, [dataOf(dense(1), b, 16)]);
	await d.flush();
	const full = dir.bytes;
	assert.ok(full - empty > BLOCKS * BLOCK * 0.4);
	for (let i = 2; i < 12; i++) for (let b = 0; b < BLOCKS; b += 16) {
		await d.write(b * BLOCK, [dataOf(dense(i), b, 16)]);
		if (b % 128 === 0) await d.maintain(false);
	}
	await settle(d);
	assert.ok(dir.bytes < full * 1.5, `${dir.bytes} bytes after 10 times the same writes, ${full} before`);
	await d.discard(0, BLOCKS * BLOCK);
	await d.flush();
	await settle(d);
	assert.ok(dir.bytes - empty <= 2 * SEGMENT, `${dir.bytes - empty} bytes after a discard of everything`);
	assert.equal(d.info().liveBytes, 0);
});

test("a full host: the writes wait, the owner knows, and nothing is lost", async () => {
	const events: DiskEvent[] = [], waits: (() => void)[] = [];
	const { dir, d } = await fresh({ onEvent: (e) => events.push(e), delay: () => new Promise((r) => { waits.push(r); }) });
	dir.quota = dir.bytes + 6 * SEGMENT;
	let done = 0, failed: unknown = null;
	const work = (async () => {
		for (let b = 0; b < BLOCKS; b += 16) {
			await d.write(b * BLOCK, [dataOf(dense(7), b, 16)]);
			done++;
		}
		await d.flush();
	})().catch((e) => { failed = e; });
	while (!waits.length && !failed) await new Promise((r) => setImmediate(r));
	assert.equal(failed, null);
	const states = () => events.map((e) => (e.type === "space" ? e.state : String(e.error)));
	assert.deepEqual(states(), ["low", "stalled"]);
	assert.ok(done > 5 && done < BLOCKS / 16, `${done} writes`);
	// Reads work while the writes wait.
	const b = new Uint8Array(BLOCK);
	await d.read(0, [b]);
	assert.equal(changesIn(b)[0], dense(7));
	dir.quota = Infinity;
	d.retry();
	await work;
	assert.equal(failed, null);
	await settle(d);
	assert.equal(states().at(-1), "ok");
	const all = new Uint8Array(BLOCKS * BLOCK);
	dir.kill();
	const again = await SegDisk.open(dir.mount(), OPTS);
	await again.read(0, [all]);
	assert.ok(changesIn(all).every((x) => x === dense(7)));
});

test("a discard on a full disk makes space without the owner", async () => {
	const { dir, d } = await fresh({ delay: () => new Promise((r) => setTimeout(r, 5)) });
	dir.quota = dir.bytes + 6 * SEGMENT;
	const blocks = 6 * SEGMENT / BLOCK * 0.7 & -16;
	for (let round = 0; round < 6; round++) {
		for (let b = 0; b < blocks; b += 16) await d.write(b * BLOCK, [dataOf(dense(round + 1), b, 16)]);
		await d.flush();
		await d.discard(0, blocks * BLOCK);
	}
	assert.equal(d.failed, null);
});

test("an I/O error stops the writes for ever, with one report", async () => {
	const events: DiskEvent[] = [], { d } = await fresh({ onEvent: (e) => events.push(e) });
	await d.write(0, [dataOf(1, 0, 1)]);
	const f = d.store.log.file!, bad = Object.assign(new Error("the medium does not work"), { name: "InvalidStateError" });
	f.flush = () => { throw bad; };
	await assert.rejects(async () => d.flush(), bad);
	await assert.rejects(async () => d.write(0, [dataOf(2, 0, 1)]), bad);
	await assert.rejects(async () => d.flush(), bad);
	assert.deepEqual(events, [{ type: "error", error: bad }]);
});

test("an error of a flush on the other thread is never lost", async () => {
	const { d } = await fresh(), bad = Object.assign(new Error("lost"), { name: "InvalidStateError" });
	const f = d.store.log.file! as { flushLater?: () => Promise<void> };
	f.flushLater = async () => { throw bad; };
	await d.write(0, [dataOf(1, 0, 1)]);
	const p = d.flush() as Promise<void>;
	delete f.flushLater;
	await assert.rejects(p, bad);
	// The host says now that all is well.
	assert.throws(() => d.store.flushLog(), bad);
	await assert.rejects(async () => d.flush(), bad);
	await assert.rejects(async () => d.write(0, [dataOf(2, 0, 1)]), bad);
});

test("a flush that fails in the housekeeping is an error for the next flush of the guest", async () => {
	const { d } = await fresh(), bad = Object.assign(new Error("lost"), { name: "InvalidStateError" }), f = d.store.log.file!;
	await d.write(0, [dataOf(1, 0, 1)]);
	const flush = f.flush;
	f.flush = () => { throw bad; };
	const work = d.keeper.checkpoint().catch((e) => e);
	f.flush = flush;
	assert.throws(() => d.flush(), bad);
	assert.equal(await work, bad);
});

test("host flushes for each guest flush", async () => {
	const { d } = await fresh(), flushes = async (fn: () => unknown) => {
		const n = d.info().fileFlushes!;
		await fn();
		return d.info().fileFlushes! - n;
	};
	await d.write(0, [dataOf(1, 0, 1)]);
	await d.flush();
	assert.equal(await flushes(() => d.flush()), 0, "nothing is new");
	assert.equal(await flushes(async () => {
		await d.write(0, [dataOf(2, 0, 1)]);
		await d.flush();
	}), 1, "one block");
	assert.equal(await flushes(async () => {
		for (let i = 0; i < 40; i++) await d.write((i * 17 % BLOCKS) * BLOCK, [dataOf(3, i * 17 % BLOCKS, 1)]);
		await d.flush();
	}), 1, "40 blocks in different places");
	assert.equal(await flushes(async () => {
		while (d.store.log.seg === 0) await d.write(0, [dataOf(dense(4), 0, 16)]);
		await d.flush();
	}), 2, "the log goes to the next segment");
});

test("requests that are not in whole blocks", async () => {
	const { d } = await fresh(), flat = new Uint8Array(BLOCKS * BLOCK), r = random(9);
	for (let i = 0; i < 400; i++) {
		const len = 512 * (1 + Math.floor(r() * 60)), off = 512 * Math.floor(r() * ((flat.length - len) / 512)), k = r();
		if (k < 0.6) {
			const b = new Uint8Array(len).map(() => r() * 256), cut = 512 * Math.floor(r() * len / 512);
			await d.write(off, [b.subarray(0, cut), b.subarray(cut)]);
			flat.set(b, off);
		} else if (k < 0.8) {
			await d.writeZeroes(off, len);
			flat.fill(0, off, off + len);
		} else {
			const b = new Uint8Array(len);
			await d.read(off, [b.subarray(0, 512), b.subarray(512)]);
			assert.equal(Buffer.compare(b, flat.subarray(off, off + len)), 0);
		}
	}
	// A discard is only a hint: it must not touch the parts of blocks at its ends.
	await d.write(0, [dataOf(1, 0, 4)]);
	await d.discard(512, 3 * BLOCK);
	const b = new Uint8Array(4 * BLOCK);
	await d.read(0, [b]);
	assert.deepEqual([...changesIn(b)].map((x) => (x ? 1 : 0)).join(""), "1".repeat(8) + "0".repeat(16) + "1".repeat(8));
});

test("a larger disk keeps its content; a smaller one is refused", async () => {
	const { dir, d } = await fresh();
	await d.write(0, [dataOf(5, 0, 16)]);
	d.grow(4 * BLOCKS * BLOCK);
	await d.write((4 * BLOCKS - 1) * BLOCK, [dataOf(6, 4 * BLOCKS - 1, 1)]);
	assert.throws(() => d.grow(BLOCK));
	await d.stop();
	const again = await SegDisk.open(dir.mount(), OPTS), b = new Uint8Array(BLOCK);
	assert.equal(again.size, 4 * BLOCKS * BLOCK);
	await again.read((4 * BLOCKS - 1) * BLOCK, [b]);
	assert.equal(changesIn(b, 4 * BLOCKS - 1)[0], 6);
	await again.read(0, [b]);
	assert.equal(changesIn(b)[0], 5);
});
