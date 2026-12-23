// SPDX-License-Identifier: 0BSD
// Work that overlaps: what one part does while a different one waits.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backend, SyncFile } from "../src/backend.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { Flusher } from "../src/flusher.ts";
import { MAX_SLOTS, RESERVE } from "../src/format.ts";
import { opfsFiles } from "../src/opfs.ts";
import { Segments, poolNames } from "../src/segments.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";

const SEGMENT = 256 * 1024, BLOCKS = 1024;
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 16 };

/** A change number whose data does not compress, near n. */
const dense = (n: number): number => {
	let op = n * 1000 + 1;
	while (Math.imul(op, 0x9e3779b1) >= 0) op++;
	return op;
};

async function fresh(be: (b: Backend) => Backend = (b) => b, o: DiskOptions = {}): Promise<{ dir: ModelDir; d: SegDisk }> {
	const dir = new ModelDir(), d = await SegDisk.open(be(dir.mount()), { ...OPTS, ...o, create: true });
	await d.format({ size: BLOCKS * BLOCK, segment: SEGMENT });
	return { dir, d };
}

/** Write cluster c with the data of change n. */
const put = async (d: SegDisk, c: number, n: number) => d.write(c * 16 * BLOCK, [dataOf(dense(n), c * 16, 16)]);

async function has(d: SegDisk, c: number, n: number): Promise<void> {
	const b = new Uint8Array(16 * BLOCK);
	await d.read(c * 16 * BLOCK, [b]);
	for (const x of changesIn(b, c * 16)) assert.equal(x, dense(n), `cluster ${c}`);
}

test("one read of a record in the file and of the next one in the buffer: later reads get the correct data", async () => {
	const { d } = await fresh();
	await put(d, 0, 1);
	await d.flush();
	await put(d, 1, 2);
	await d.read(0, [new Uint8Array(32 * BLOCK)]);
	await d.flush();
	await has(d, 1, 2);
	await has(d, 0, 1);
	d.close();
});

test("a guest starts the next segment while a checkpoint waits: the checkpoint finds it", async () => {
	const { dir, d } = await fresh(), s = d.store, room = s.reserveLog.bind(s);
	let c = 0, late: Promise<unknown> | null = null;
	// The next cluster does not fit into this segment.
	while (s.log.pos + 65536 + 128 < SEGMENT) await put(d, c, ++c);
	await d.flush();
	s.reserveLog = (n) => {
		const r = room(n);
		if (!n && r === true && !late) {
			late = Promise.resolve();
			// This runs after the look at the log, and before the work that waits for it.
			queueMicrotask(() => {
				const f = s.log.file!, write = f.write;
				f.write = () => {
					f.write = write;
					throw Object.assign(new Error("no space"), { name: "QuotaExceededError" });
				};
				late = put(d, c, c + 1);
			});
		}
		return r;
	};
	await d.keeper.checkpoint();
	await late;
	await d.flush();
	d.keeper.secure();
	dir.powerCut(() => 0);
	const again = await SegDisk.open(dir.mount(), OPTS);
	for (let i = 0; i <= c; i++) await has(again, i, i + 1);
	again.close();
});

test("a close during the work on the reserve leaves no open file", async () => {
	let hold: Promise<void> | null = null, go = () => {}, asked = () => {};
	const { dir, d } = await fresh((b) => ({ ...b, open: async (n, create) => {
		if (n === RESERVE && hold) {
			asked();
			await hold;
		}
		return b.open(n, create);
	} }));
	hold = new Promise((f) => { go = f; });
	const started = new Promise<void>((f) => { asked = f; }), work = d.keeper.makeSpace();
	await started;
	d.close();
	go();
	await work;
	assert.deepEqual([...dir.files].filter(([, f]) => f.open).map(([n]) => n), []);
});

/** A worker that gives its messages to the test. */
class Double {
	static last: Double;
	onmessage: (e: { data: unknown }) => void = () => {};
	onerror: () => void = () => {};
	sent: { id: number; key: number; close?: boolean }[] = [];
	constructor() { Double.last = this; }
	postMessage(m: { id: number; key: number }): void { this.sent.push(m); }
	terminate(): void {}
	answer(): void { this.onmessage({ data: { id: this.sent.shift()!.id, error: null, ms: 5 } }); }
}

const soon = (p: Promise<unknown>): Promise<string> => Promise.race([p.then(() => "done"), new Promise<string>((f) => setTimeout(f, 50, "waits"))]);

test("a flush worker that does not start: the flush is done here, and nothing waits for the worker later", async () => {
	const w = new Double(), f = new Flusher(w as unknown as Worker, true);
	let here = 0;
	const flush = f.flush(1, {} as FileSystemFileHandle, () => { here++; });
	w.onerror();
	assert.equal(await soon(flush), "done");
	assert.equal(here, 1);
	assert.equal(await soon(f.forget(1)), "done");
});

test("a file opens again only after the flush worker closed it", async () => {
	let size = 4096;
	const handle: SyncFile = { read: () => 0, write: () => 0, truncate: () => {}, getSize: () => size, flush: () => {}, close: () => {} };
	const dir = { getFileHandle: async (name: string) => ({ name, createSyncAccessHandle: async () => handle }) } as unknown as FileSystemDirectoryHandle;
	const real = { Worker: globalThis.Worker, setTimeout: globalThis.setTimeout };
	Object.assign(globalThis, { Worker: Double, setTimeout: () => 0 });
	let be: Backend;
	try {
		be = opfsFiles(dir, { flushWorker: "always" });
	} finally {
		Object.assign(globalThis, real);
	}
	const w = Double.last;
	// With `grown`, the length changed before the close, and the worker had to close the file for that.
	for (const grown of [false, true]) {
		const f = await be.open("seg-0000", false);
		assert.equal(f.flushLater!(), null);
		const later = f.flushLater!()!;
		w.answer();
		await later;
		if (grown) {
			size += 4096;
			assert.equal(f.flushLater!(), null);
		}
		f.close();
		assert.equal(w.sent.length, 1);
		assert.ok(w.sent[0]!.close);
		const again = be.open("seg-0000", false);
		assert.equal(await soon(again), "waits");
		assert.equal(await soon(be.open("seg-0001", false)), "done");
		w.answer();
		assert.equal(await soon(again), "done");
	}
	be.end!();
});

test("a full host gives back the segments that are ready before it needs a checkpoint for the others", async () => {
	const { d } = await fresh(), k = d.keeper, { segs } = d.store;
	for (let c = 0; c < 9; c++) await put(d, c, c);
	const [first, second] = [0, 1].map((n) => [...segs.state.keys()].filter((i) => segs.state[i])[n]!) as [number, number];
	for (let c = 0; c < 4; c++) await put(d, c, 20 + c);
	await k.checkpoint();
	await k.checkpoint();
	assert.ok(segs.deadAt[first] && segs.deadAt[first] < k.ckpt.id);
	for (let c = 4; c < 9; c++) await put(d, c, 20 + c);
	assert.deepEqual([segs.live[second], segs.deadAt[second]], [0, 0]);
	k.checkpointNow = () => { throw Object.assign(new Error("no space"), { name: "QuotaExceededError" }); };
	await d.maintain(true);
	assert.deepEqual([segs.state[first], segs.state[second]], [0, 1]);
	d.close();
});

test("a format that cannot make all of its files leaves none of them open", async () => {
	for (const bad of ["ckpt-b", RESERVE]) {
		const dir = new ModelDir(), be = dir.mount();
		const d = await SegDisk.open({ ...be, open: async (n, c) => {
			if (n === bad) throw Object.assign(new Error("no space"), { name: "QuotaExceededError" });
			return be.open(n, c);
		} }, { ...OPTS, create: true });
		await assert.rejects(d.format({ size: BLOCKS * BLOCK, segment: SEGMENT }), { name: "QuotaExceededError" });
		d.close();
		assert.deepEqual([...dir.files].filter(([, f]) => f.open).map(([n]) => n), []);
	}
});

test("a format that cannot open all of its segments leaves none of them open", async () => {
	const dir = new ModelDir(), be = dir.mount(), first = await SegDisk.open(be, { ...OPTS, create: true });
	await first.format({ size: BLOCKS * BLOCK, segment: SEGMENT });
	first.close();
	const d = await SegDisk.open({ ...be, open: async (n, c) => {
		if (n === "seg-0001" && !c) throw Object.assign(new Error("in use"), { name: "DiskInUseError" });
		return be.open(n, c);
	} }, { ...OPTS, create: true });
	await assert.rejects(d.format({ size: BLOCKS * BLOCK, segment: SEGMENT }), { name: "DiskInUseError" });
	d.close();
	assert.deepEqual([...dir.files].filter(([, f]) => f.open).map(([n]) => n), []);
});

test("the pool: a segment that recovery found in use is not a new one, and a file with a different name is not ours", () => {
	const segs = new Segments(new ModelDir().mount(), { batch: 2, maxOpen: 6 });
	segs.count = 2;
	segs.absent.add(1);
	segs.adopt(1);
	assert.equal(segs.absent.size, 0);
	assert.deepEqual(poolNames(["seg-0000", "seg-0002", `seg-${MAX_SLOTS}`, "seg-99999999999999999999", "seg-3", "seg-00004", "super"]), { count: 3, missing: [1] });
});

test("a format that the host refuses before its first write leaves the disk as it was", async () => {
	const dir = new ModelDir(), be = dir.mount();
	let full = false;
	const d = await SegDisk.open({ ...be, open: async (n, c) => {
		const f = await be.open(n, c);
		return n !== "super" ? f : { ...f, flush: () => {
			if (full) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
			f.flush();
		} };
	} }, { ...OPTS, create: true });
	await d.format({ size: BLOCKS * BLOCK, segment: SEGMENT });
	await d.write(0, [dataOf(1, 0, 4)]);
	full = true;
	await assert.rejects(d.format({ size: BLOCKS * BLOCK, segment: SEGMENT }), { name: "QuotaExceededError" });
	const got = new Uint8Array(4 * BLOCK);
	await d.read(0, [got]);
	assert.deepEqual(got, dataOf(1, 0, 4));
	d.close();
});
