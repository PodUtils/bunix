// SPDX-License-Identifier: 0BSD
// Space, flushes, and requests with difficult limits.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CorruptDiskError } from "../src/backend.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { UNIT, UNIT_BITS } from "../src/format.ts";
import type { DiskEvent } from "../src/keeper.ts";
import { newRefs } from "../src/map.ts";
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

for (const depth of [1, 8]) test(`a full host with much garbage, small writes in random order, ${depth} at a time: they never stop`, async () => {
	const states: string[] = [], { dir, d } = await fresh({ batch: 4, onEvent: (e) => states.push(e.type === "space" ? e.state : String(e.error)), delay: async () => { throw new Error("stalled"); } }, 8192), r = random(depth);
	dir.quota = 24 * K * K;
	const used = 4000, now = new Uint32Array(used);
	let n = 0;
	const put = (at: number) => { now[at] = dense(++n); return d.write(at * 2 * BLOCK, [dataOf(now[at]!, at * 2, 1)]); };
	for (let i = 0; i < used; i++) await put(i);
	const before = dir.written;
	for (let i = 0; i < 12000; i += depth) {
		await Promise.all(Array.from({ length: depth }, () => put(Math.floor(r() * used))));
		if (i % 64 === 0) await d.maintain(i % 256 === 0);
	}
	await d.flush();
	assert.ok(states.includes("low"), "the host was never full");
	const cost = (dir.written - before) / (12000 * BLOCK);
	assert.ok(cost < 8, `${cost} bytes written for each byte of the guest`);
	const b = new Uint8Array(BLOCK);
	for (let at = 0; at < used; at++) {
		await d.read(at * 2 * BLOCK, [b]);
		assert.ok(changesIn(b, at * 2).every((x) => x === now[at]), `block ${at * 2}`);
	}
});

for (const used of [230, 260, 275]) test(`a full host with ${used} clusters and many large writes at the same time: none of them takes the space of the collector`, async () => {
	const { dir, d } = await fresh({ delay: async () => { throw new Error("stalled"); } }, 8192), r = random(512), n = 16;
	dir.quota = 24 * K * K;
	let op = 0, low = 0;
	const now = new Uint32Array(used), put = (at: number) => { now[at] = dense(++op); return d.write(at * n * BLOCK, [dataOf(now[at]!, at * n, n)]); };
	for (let i = 0; i < used; i++) await put(i);
	for (let i = 0; i < 12; i++) {
		await Promise.all(Array.from({ length: 32 }, () => put(Math.floor(r() * used))));
		if (d.space !== "ok") low++;
		if (i % 8 === 0) await d.maintain(i === 0);
	}
	assert.ok(low, "the host was never full");
	const b = new Uint8Array(BLOCK);
	for (let at = 0; at < used; at++) {
		await d.read(at * n * BLOCK, [b]);
		assert.equal(changesIn(b, at * n)[0], now[at]);
	}
});

test("a damaged segment on a full host: a report, and the other garbage gives the space", async () => {
	const errors: string[] = [], { dir, d } = await fresh({ onEvent: (e) => { if (e.type === "error") errors.push(e.error.name); } }), { segs } = d.store;
	// Each segment gets half garbage. Then some of them have wrong bytes in a live record.
	for (let b = 0; b < 512; b += 16) await d.write(b * BLOCK, [dataOf(dense(1), b, 16)]);
	for (let b = 0; b < 512; b += 32) await d.write(b * BLOCK, [dataOf(dense(2), b, 16)]);
	await d.flush();
	const refs = newRefs();
	assert.equal(d.store.map.lookup(16 / 16, refs), 1);
	const { loc } = refs[0]!, seg = loc >>> UNIT_BITS, f = await segs.hold(seg), at = (loc & (1 << UNIT_BITS) - 1) * UNIT + 100, x = new Uint8Array(1);
	f.read(x, { at });
	f.write(x.map((v) => v ^ 1), { at });
	segs.release(seg);
	dir.quota = dir.bytes + SEGMENT;
	// New blocks each time: a segment without data does not come by itself.
	for (let b = 512; b < 768; b += 16) await d.write(b * BLOCK, [dataOf(dense(3), b, 16)]);
	await d.flush();
	assert.deepEqual(errors, ["CorruptDiskError"]);
	assert.equal(d.failed, null);
	const b = new Uint8Array(BLOCK);
	await d.read(512 * BLOCK, [b]);
	assert.equal(changesIn(b, 512)[0], dense(3));
});

test("a full host without a reserve: segments without data give their space before the collector copies", async () => {
	// Large segments: the copies of one of them do not fit into the buffer, so they need space on the host.
	const dir = new ModelDir(), blocks = 8192, first = await SegDisk.open(dir.mount(), { ...OPTS, create: true });
	await first.format({ size: blocks * BLOCK, segment: 2048 * K });
	for (let b = 0; b < blocks; b += 16) await first.write(b * BLOCK, [dataOf(dense(1), b, 16)]);
	await first.stop();
	dir.kill();
	dir.load({ reserve: new Uint8Array(0) });
	const d = await SegDisk.open(dir.mount(), { ...OPTS, delay: async () => { throw new Error("stalled"); } });
	// The first segments have no data, and the others have garbage.
	await d.discard(0, blocks / 2 * BLOCK);
	for (let b = blocks / 2; b < blocks; b += 64) await d.discard(b * BLOCK, 16 * BLOCK);
	// No checkpoint needs the first ones now, but nobody emptied them.
	for (let i = 0; i < 2; i++) await d.keeper.checkpoint();
	assert.ok(d.keeper.collector.dead().length > 3, String(d.keeper.collector.dead().length));
	dir.quota = dir.bytes;
	for (let b = 0; b < 1024; b += 16) await d.write(b * BLOCK, [dataOf(dense(2), b, 16)]);
	await d.flush();
	const b = new Uint8Array(BLOCK);
	for (const [at, op] of [[0, 2], [63, 2], [blocks / 2 + 28, 1]] as const) {
		await d.read(at * BLOCK, [b]);
		assert.equal(changesIn(b, at)[0], dense(op));
	}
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

test("a host that takes no new file: a disk without some of its empty files opens, and makes them later", async () => {
	const { dir, d } = await fresh();
	await d.write(0, [dataOf(1, 0, 64)]);
	await d.stop();
	// The names of two empty segments were not durable at a power cut.
	const empty = [...dir.files].filter(([n, f]) => n.startsWith("seg-") && !f.size).map(([n]) => n).slice(-2);
	assert.equal(empty.length, 2);
	for (const n of empty) dir.files.delete(n);
	const be = dir.mount(), full = () => Object.assign(new Error("full"), { name: "QuotaExceededError" });
	let takes = false;
	const e = await SegDisk.open({
		...be,
		open: async (n, c) => {
			if (c && !takes && !dir.files.has(n)) throw full();
			return be.open(n, c);
		},
		syncNames: async () => {
			if (!takes) throw full();
			await be.syncNames();
		},
	}, { ...OPTS, delay: async () => { await new Promise((r) => setImmediate(r)); } });
	const got = new Uint8Array(64 * BLOCK);
	await e.read(0, [got]);
	assert.deepEqual(got, dataOf(1, 0, 64));
	assert.ok(empty.every((n) => !dir.files.has(n)));
	const all = Promise.all(Array.from({ length: 48 }, async (_, i) => { await e.write((64 + i * 16) * BLOCK, [dataOf(2 + i, 64 + i * 16, 16)]); }));
	await new Promise((r) => setTimeout(r, 50));
	takes = true;
	await all;
	await e.flush();
	assert.ok(empty.every((n) => dir.files.has(n)));
	dir.powerCut(random(5));
	const again = await SegDisk.open(dir.mount(), OPTS), data = new Uint8Array(16 * BLOCK);
	for (let i = 0; i < 48; i++) {
		await again.read((64 + i * 16) * BLOCK, [data]);
		assert.deepEqual(data, dataOf(2 + i, 64 + i * 16, 16), `write ${i}`);
	}
});

test("idle collection goes on after it skips each damaged segment", async t => {
	const { d } = await fresh();
	t.after(() => d.close());
	for (let b = 0; b < 512; b += 16) await d.write(b * BLOCK, [dataOf(dense(1), b, 16)]);
	for (let b = 0; b < 512; b += 32) await d.write(b * BLOCK, [dataOf(dense(2), b, 16)]);
	await d.flush();
	const { collector, reader } = d.keeper, load = reader.load.bind(reader);
	reader.load = (...args) => {
		if (collector.bad.size < 3) throw new CorruptDiskError("damaged record");
		return load(...args);
	};
	await settle(d);
	assert.equal(collector.bad.size, 3);
});
