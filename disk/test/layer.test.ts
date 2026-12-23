// SPDX-License-Identifier: 0BSD
// A disk whose old content stays in a file of the user (layer.ts,
// pack-file.ts): requests, crashes at any call, a file that is away, and a
// save that replaces the file.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../src/device.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { exportDisk, importDisk } from "../src/image.ts";
import type { DiskEvent } from "../src/keeper.ts";
import { LayerDisk } from "../src/layer.ts";
import type { Source } from "../src/moment.ts";
import { IndexWriter, PackFile, type Bytes } from "../src/pack-file.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, BLOCKS = 1024, SIZE = BLOCKS * BLOCK, SEGMENT = 192 * K, REF = { machine: "layered" };
/** More of them: SEEDS=1000 node --test ... */
const SEEDS = Number(process.env.SEEDS ?? 24);
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 6, ckptBytes: 96 * K };

interface Saved {
	pack: Uint8Array;
	index: Uint8Array;
}

/** A file in memory. `away`: each read fails, as with a drive that is unplugged. */
class MemoryFile {
	saved: Saved;
	away = false;
	reads = 0;
	constructor(s: Saved) {
		this.saved = s;
	}
	#bytes(b: Uint8Array): Bytes {
		return { size: b.length, read: async (at, n) => {
			await new Promise((r) => setImmediate(r));
			this.reads++;
			if (this.away || b !== this.saved.pack && b !== this.saved.index) throw Object.assign(new Error("the file is gone or changed"), { name: "NotReadableError" });
			return b.slice(at, at + n);
		} };
	}
	open(): Promise<PackFile> {
		return PackFile.open(this.#bytes(this.saved.pack), this.#bytes(this.saved.index));
	}
}

async function save(d: SegDisk | Source, onPiece?: () => Promise<void>): Promise<Saved> {
	const index = new IndexWriter(), parts: Uint8Array[] = [];
	for await (const p of exportDisk(d, { onRecord: index.add }) as unknown as AsyncIterable<Uint8Array>) {
		parts.push(p);
		await onPiece?.();
	}
	return { pack: new Uint8Array(Buffer.concat(parts)), index: index.bytes() };
}

/** A disk with content, as a file; and that content. */
async function makeBase(r: () => number): Promise<{ file: MemoryFile; flat: Uint8Array }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, create: true }), flat = new Uint8Array(SIZE);
	await d.format({ size: SIZE, segment: SEGMENT, identity: "the image" });
	for (let i = 0; i < 40; i++) {
		const n = 1 + Math.floor(r() * 40), first = Math.floor(r() * (BLOCKS - n)), data = dataOf(1000 + i, first, n);
		await d.write(first * BLOCK, [data]);
		flat.set(data, first * BLOCK);
	}
	return { file: new MemoryFile(await save(d)), flat };
}

const openLayer = async (dir: ModelDir, file: MemoryFile, o: { create?: boolean; size?: number; onLost?: (e: Error) => void } = {}) =>
	(await LayerDisk.open(dir.home(), { ...REF, create: o.create ?? false, size: o.size ?? 0, segment: SEGMENT }, await file.open(), { ...OPTS, onLost: o.onLost })).disk;

async function all(d: LayerDisk | SegDisk): Promise<Uint8Array> {
	const b = new Uint8Array(d.size);
	await d.read(0, [b]);
	return b;
}

const same = (a: Uint8Array, b: Uint8Array, what: string) => {
	for (let at = 0; at < b.length; at += BLOCK) assert.ok(!Buffer.compare(a.subarray(at, at + BLOCK), b.subarray(at, at + BLOCK)), `${what}: block ${at / BLOCK}`);
};

test("reads, writes, discards of each size over a base", async () => {
	for (let seed = 1; seed <= SEEDS / 4; seed++) {
		const r = random(seed), { file, flat } = await makeBase(r), dir = new ModelDir(), d = await openLayer(dir, file, { create: true });
		same(await all(d), flat, "the base");
		for (let i = 0; i < 300; i++) {
			const whole = r() < 0.6, unit = whole ? BLOCK : 512, len = unit * (1 + Math.floor(r() * (whole ? 40 : 60))), off = unit * Math.floor(r() * ((SIZE - len) / unit)), k = r();
			if (k < 0.4) {
				const b = whole ? dataOf(i + 1, off / BLOCK, len / BLOCK) : new Uint8Array(len).map(() => r() * 256), cut = 512 * Math.floor(r() * len / 512);
				await d.write(off, [b.subarray(0, cut), b.subarray(cut)]);
				flat.set(b, off);
			} else if (k < 0.55) {
				await d.writeZeroes(off, len);
				flat.fill(0, off, off + len);
			} else if (k < 0.65) await d.flush();
			else {
				const b = new Uint8Array(len), cut = 512 * Math.floor(r() * len / 512);
				await d.read(off, [b.subarray(0, cut), b.subarray(cut)]);
				assert.equal(Buffer.compare(b, flat.subarray(off, off + len)), 0, `read ${off} ${len}`);
			}
			if (r() < 0.05) await d.maintain(true);
		}
		same(await all(d), flat, "at the end");
		await d.stop();
		dir.kill();
		const again = await openLayer(dir, file);
		same(await all(again), flat, "after a clean stop");
		// The complete content as a new file, and as a normal disk.
		const copy = await SegDisk.open(new ModelDir().mount(), { ...OPTS, create: true }), out = await save(again);
		await importDisk(copy, new Blob([out.pack as Uint8Array<ArrayBuffer>]).stream() as ReadableStream<Uint8Array>, { machine: "copy", segment: SEGMENT });
		same(await all(copy), flat, "a save");
		assert.equal(copy.super.identity, "the image");
	}
});

test("a crash at any call: each block is old or new, and nothing that was flushed is lost", async () => {
	let cuts = 0;
	for (let seed = 1; seed <= SEEDS * 4; seed++) {
		const r = random(seed), { file, flat } = await makeBase(r), dir = new ModelDir({ later: r() < 0.5 });
		let d = await openLayer(dir, file, { create: true }), op = 0;
		/** For each block: the contents that it can have. The first one is from before the newest flush. */
		const can: Uint8Array[][] = Array.from({ length: BLOCKS }, (_, b) => [flat.slice(b * BLOCK, (b + 1) * BLOCK)]);
		for (let round = 0; round < 4; round++) {
			dir.cutAt = dir.calls + 1 + Math.floor(r() * 260);
			try {
				for (let i = 0; i < 80; i++) {
					const n = 1 + Math.floor(r() * 20), first = Math.floor(r() * (BLOCKS - n)), k = r();
					if (k < 0.75) {
						const zero = k < 0.2, data = zero ? new Uint8Array(n * BLOCK) : dataOf(++op, first, n);
						for (let b = 0; b < n; b++) can[first + b]!.push(data.slice(b * BLOCK, (b + 1) * BLOCK));
						await (zero ? d.discard(first * BLOCK, n * BLOCK) : d.write(first * BLOCK, [data]));
					} else if (k < 0.9) {
						const now = can.map((c) => c.length - 1);
						await d.flush();
						now.forEach((x, b) => can[b]!.splice(0, x));
					} else await d.maintain(k > 0.95);
				}
			} catch (e) {
				assert.ok(dir.off, String((e as Error).stack));
			}
			if (dir.off) cuts++;
			if (r() < 0.6) dir.powerCut(r);
			else dir.kill();
			d = await openLayer(dir, file);
			const got = await all(d);
			for (let b = 0; b < BLOCKS; b++) {
				const g = got.subarray(b * BLOCK, (b + 1) * BLOCK), i = can[b]!.findLastIndex((x) => !Buffer.compare(x, g));
				assert.ok(i >= 0, `seed ${seed}, round ${round}: block ${b} is none of ${can[b]!.length}: ${changesIn(g, b)[0]}`);
				can[b] = [g.slice()];
			}
		}
	}
	assert.ok(cuts > SEEDS, `${cuts} cuts`);
});

test("a file that is away: the requests wait, and go on with the same file only", async () => {
	const r = random(5), { file, flat } = await makeBase(r), { file: other } = await makeBase(random(6)), dir = new ModelDir();
	let lost = 0;
	const d = await openLayer(dir, file, { create: true, onLost: () => { lost++; } });
	file.away = true;
	let done = 0;
	const reads = [0, 1, 2].map(async (i) => {
		const b = new Uint8Array(SIZE / 4);
		await d.read(i * SIZE / 4, [b]);
		done++;
		return b;
	});
	// What the top has is there all the time.
	const own = dataOf(7, 900, 4);
	await d.write(900 * BLOCK, [own]);
	flat.set(own, 900 * BLOCK);
	await d.flush();
	for (let i = 0; i < 30; i++) await new Promise((f) => setImmediate(f));
	const b = new Uint8Array(4 * BLOCK);
	await d.read(900 * BLOCK, [b]);
	assert.equal(Buffer.compare(b, own), 0);
	assert.deepEqual([lost, done, d.lost], [1, 0, true]);
	const wrong = await other.open();
	assert.throws(() => d.attach(wrong), { name: "OtherBaseError" });
	assert.equal(done, 0);
	file.away = false;
	await d.attach(await file.open());
	for (const [i, x] of (await Promise.all(reads)).entries()) same(x, flat.slice(i * SIZE / 4, (i + 1) * SIZE / 4), "after the wait");
	same(await all(d), flat, "all");
	await assert.rejects(openLayer(dir, other), { name: "DiskInUseError" });
	d.close();
	await assert.rejects(openLayer(dir, other), { name: "OtherBaseError" });
	await assert.rejects(SegDisk.open(await dir.home().dir((await dir.home().dirs())[0]!, false), OPTS), { name: "UnsupportedDiskError" });
	// A request that waits ends with the disk.
	const again = await openLayer(dir, file);
	file.away = true;
	const late = all(again);
	for (let i = 0; i < 10; i++) await new Promise((f) => setImmediate(f));
	again.close();
	await assert.rejects(late, /closed/);
});

test("a save over the file while the guest writes, with a crash at any call", async () => {
	let done = 0, crashed = 0;
	for (let seed = 1; seed <= SEEDS * 4; seed++) {
		const r = random(seed), { file, flat } = await makeBase(r), dir = new ModelDir({ later: r() < 0.5 }), tick = () => new Promise<void>((f) => setImmediate(f));
		let d = await openLayer(dir, file, { create: true }), op = 0, stop = false;
		/** For each block: the contents that it can have. A flush covers the changes that were complete at its start. */
		const can: { data: Uint8Array; done: boolean }[][] = Array.from({ length: BLOCKS }, (_, b) => [{ data: flat.slice(b * BLOCK, (b + 1) * BLOCK), done: true }]);
		/** The parts of the guest write at the same time, each to a third of the disk. */
		const step = async (part = Math.floor(r() * 3)) => {
			const n = 1 + Math.floor(r() * 24), first = Math.floor(r() * (BLOCKS / 3 - n) + part * BLOCKS / 3), k = r();
			if (k < 0.15) {
				const now = can.map((c) => c.findLast((x) => x.done)!);
				await d.flush();
				now.forEach((x, b) => can[b]!.splice(0, Math.max(0, can[b]!.indexOf(x))));
				return;
			}
			const data = k < 0.3 ? new Uint8Array(n * BLOCK) : dataOf(++op, first, n);
			const mine = Array.from({ length: n }, (_, b) => ({ data: data.slice(b * BLOCK, (b + 1) * BLOCK), done: false }));
			mine.forEach((x, b) => can[first + b]!.push(x));
			await (k < 0.3 ? d.discard(first * BLOCK, n * BLOCK) : d.write(first * BLOCK, [data]));
			for (const x of mine) x.done = true;
			if (k > 0.95) await d.maintain(true, tick);
		};
		for (let i = 0; i < 60; i++) await step();
		if (seed % 4) dir.cutAt = dir.calls + 1 + Math.floor(r() * 250);
		const old = file.saved, guest = Promise.all([0, 1, 2].map(async (part) => { while (!stop) { await step(part); await tick(); } })).catch((e) => { if (!dir.off && !(e instanceof PowerCut)) throw e; });
		try {
			await d.replaceBase(async (s) => {
				const next = await save(s, tick), id = (await new MemoryFile(next).open()).id;
				return { id, place: async () => {
					file.saved = next;
					return file.open();
				} };
			});
			done++;
		} catch (e) {
			assert.ok(dir.off, `seed ${seed}: ${(e as Error).stack}`);
			crashed++;
		}
		stop = true;
		await guest;
		if (!dir.off) {
			dir.cutAt = Infinity;
			assert.notEqual(file.saved, old);
			await d.flush();
			const got = await all(d);
			for (let b = 0; b < BLOCKS; b++) assert.equal(Buffer.compare(got.subarray(b * BLOCK, (b + 1) * BLOCK), can[b]!.at(-1)!.data), 0, `seed ${seed}: block ${b} after the save`);
		}
		if (r() < 0.6) dir.powerCut(r);
		else dir.kill();
		d = await openLayer(dir, file);
		const got = await all(d);
		for (let b = 0; b < BLOCKS; b++) {
			const g = got.subarray(b * BLOCK, (b + 1) * BLOCK);
			assert.ok(can[b]!.some((x) => !Buffer.compare(x.data, g)), `seed ${seed}: block ${b} after a crash is none of ${can[b]!.length}: ${changesIn(g, b)[0]}`);
		}
	}
	assert.ok(done > SEEDS / 2 && crashed > SEEDS / 2, `${done} saves, ${crashed} crashes`);
});

/** Save a layer over its file. `fail`: the file is replaced, and then something goes wrong. */
const replace = (d: LayerDisk, file: MemoryFile, o: { fail?: boolean; before?: () => Promise<void> } = {}) => d.replaceBase(async (s) => {
	const next = await save(s), id = (await new MemoryFile(next).open()).id;
	return { id, place: async () => {
		await o.before?.();
		file.saved = next;
		if (o.fail) throw Object.assign(new Error("the drive is away"), { name: "NotFoundError" });
		return file.open();
	} };
});

test("parts of one block, written at the same time", async () => {
	for (let seed = 1; seed <= SEEDS; seed++) {
		const r = random(seed), { file, flat } = await makeBase(r), dir = new ModelDir(), d = await openLayer(dir, file, { create: true });
		await Promise.all(Array.from({ length: 40 }, async (_, i) => {
			// Each writes its own sectors. Some writes cover whole blocks of others that came before.
			const at = 512 * i, b = new Uint8Array(512).fill(i + 1);
			flat.set(b, at);
			await d.write(at, [b]);
		}));
		same(await all(d), flat, "sectors");
		const big = new Uint8Array(4 * BLOCK).fill(200), small = new Uint8Array(100).fill(7);
		await Promise.all([d.write(BLOCK + 50, [small]), d.write(BLOCK, [big]), d.write(2 * BLOCK + 9, [small]), d.writeZeroes(3 * BLOCK, BLOCK), d.write(3 * BLOCK + 1, [small])]);
		flat.set(big, BLOCK);
		flat.set(small, 2 * BLOCK + 9);
		flat.fill(0, 3 * BLOCK, 4 * BLOCK);
		flat.set(small, 3 * BLOCK + 1);
		same(await all(d), flat, "in the order of the calls");
	}
});

test("the file is replaced, and then the drive is away: both files stay right until one is there again", async () => {
	for (const kill of [false, true]) {
		const { file, flat } = await makeBase(random(21)), dir = new ModelDir(), hole = flat.findIndex((_, i) => i % BLOCK === 0 && flat.subarray(i, i + BLOCK).every((x) => !x)) / BLOCK;
		let lost = 0, d = await openLayer(dir, file, { create: true, onLost: () => { lost++; } });
		// The old file has nothing here, and the new one has data.
		await d.write(hole * BLOCK, [dataOf(5, hole, 1)]);
		await assert.rejects(replace(d, file, { fail: true }), { name: "NotFoundError" });
		// Nobody knows which file is there. The next read of the old one finds that it is gone.
		assert.ok(lost <= 1);
		await d.discard(hole * BLOCK, BLOCK);
		await d.flush();
		if (kill) {
			dir.powerCut(random(3));
			d = await openLayer(dir, file);
		} else await d.attach(await file.open());
		same(await all(d), flat, kill ? "after a crash" : "after attach()");
		await replace(d, file);
		same(await all(d), flat, "after another save");
	}
});

test("during a save: another save, an export, and the old file", async () => {
	const { file, flat } = await makeBase(random(22)), old = new MemoryFile(file.saved), dir = new ModelDir(), d = await openLayer(dir, file, { create: true }), data = dataOf(6, 0, 16);
	await d.write(0, [data]);
	flat.set(data);
	const first = replace(d, file, { before: async () => {
		const x = await old.open();
		// Until the step that replaces the file, it is the right one.
		if (x.id !== d.base.id) assert.throws(() => d.attach(x), { name: "OtherBaseError" });
		await assert.rejects(replace(d, file), /a save is on its way/);
	} });
	await first;
	same(await all(d), flat, "after the save");
	// An export that began before a save gives its own moment, also after the file was replaced.
	const m = await d.moment(), then = flat.slice(), more = dataOf(7, 8, 16);
	await d.write(8 * BLOCK, [more]);
	flat.set(more, 8 * BLOCK);
	await replace(d, file);
	const copy = await openLayer(new ModelDir(), new MemoryFile(await save({ moment: async () => m })), { create: true });
	same(await all(copy), then, "the export");
	same(await all(d), flat, "the disk");
	await d.stop();
	dir.kill();
	same(await all(await openLayer(dir, file)), flat, "after a start");
});

test("a read that waits while a save gives the space back", async () => {
	const { file, flat } = await makeBase(random(23)), dir = new ModelDir(), d = await openLayer(dir, file, { create: true });
	for (let b = 0; b < 640; b += 16) await d.write(b * BLOCK, [dataOf(8, b, 16)]);
	for (let b = 0; b < 640; b += 16) flat.set(dataOf(8, b, 16), b * BLOCK);
	const { segs } = d.top.store, hold = segs.hold.bind(segs);
	let go = () => {};
	const gate = new Promise<void>((f) => { go = f; });
	// The segment of the first blocks is not open, and its open takes long.
	segs.hold = async (s) => { const f = hold(s); await gate; return f; };
	const got = new Uint8Array(16 * BLOCK), read = d.read(0, [got]);
	assert.ok(read, "the read waits");
	segs.hold = hold;
	const done = replace(d, file);
	for (let i = 0; i < 400; i++) await new Promise((f) => setImmediate(f));
	go();
	await Promise.all([read, done]);
	same(got, flat.slice(0, 16 * BLOCK), "the read");
	same(await all(d), flat, "all");
});

test("requests behind the end of the disk", async () => {
	const { file } = await makeBase(random(24)), d = await openLayer(new ModelDir(), file, { create: true }), b = new Uint8Array(BLOCK);
	for (const f of [() => d.read(SIZE - 1, [b]), () => d.write(SIZE, [b]), () => d.discard(SIZE - BLOCK, 2 * BLOCK), () => d.writeZeroes(-1, 1)]) await assert.rejects(async () => f(), { name: "RangeError" });
});

test("after a save over the file, the browser has only the later changes", async () => {
	const { file } = await makeBase(random(3)), dir = new ModelDir(), d = await openLayer(dir, file, { create: true });
	for (let b = 0; b < 800; b += 16) await d.write(b * BLOCK, [dataOf(9, b, 16)]);
	const before = d.info().liveBytes!;
	await d.replaceBase(async (s) => {
		const next = await save(s), id = (await new MemoryFile(next).open()).id;
		return { id, place: async () => (file.saved = next, file.open()) };
	});
	await d.write(0, [dataOf(10, 0, 2)]);
	await d.flush();
	assert.ok(before >= 800 * BLOCK && d.info().liveBytes! <= 8 * BLOCK, `${before} bytes before, ${d.info().liveBytes} after`);
});

test("a damaged file is refused, or gives an error; it never gives wrong data", async () => {
	const { file, flat } = await makeBase(random(8)), good = file.saved, r = random(9);
	let refused = 0, failed = 0;
	for (let i = 0; i < 300; i++) {
		const hit = r() < 0.5 ? "pack" : "index", bytes = good[hit].slice(), k = r();
		file.saved = { ...good, [hit]: k < 0.2 ? bytes.slice(0, Math.floor(r() * bytes.length)) : bytes };
		if (k >= 0.2) file.saved[hit]![Math.floor(r() * bytes.length)]! ^= 1 << Math.floor(r() * 8);
		try {
			// Linux waits, and the user goes on without the damaged part.
			const d: LayerDisk = await openLayer(new ModelDir(), file, { create: true, onLost: (e) => {
				assert.equal(e.name, "CorruptDiskError");
				d.goOn();
			} });
			try {
				same(await all(d), flat, `damage ${i}`);
			} catch (e) {
				assert.equal((e as Error).name, "CorruptDiskError", String(e));
				failed++;
			}
		} catch (e) {
			assert.ok(["CorruptDiskError", "UnsupportedDiskError"].includes((e as Error).name), String((e as Error).stack));
			refused++;
		}
	}
	assert.ok(refused > 100 && failed > 50, `${refused} refused, ${failed} failed`);
});

test("a damaged part: the reads wait, and go on when a good file is there", async () => {
	const { file, flat } = await makeBase(random(18)), good = file.saved, bad = good.pack.slice();
	bad.fill(0xff, bad.length >> 1, (bad.length >> 1) + 500);
	file.saved = { ...good, pack: bad };
	const lost: string[] = [], d = await openLayer(new ModelDir(), file, { create: true, onLost: (e) => { lost.push(e.name); } });
	let done = false;
	const read = all(d).then((x) => { done = true; return x; });
	for (let i = 0; i < 300; i++) await new Promise((f) => setImmediate(f));
	assert.deepEqual([done, d.lost, lost], [false, true, ["CorruptDiskError"]]);
	// The same damaged file again changes nothing.
	await d.attach(await file.open());
	for (let i = 0; i < 300; i++) await new Promise((f) => setImmediate(f));
	assert.deepEqual([done, lost.length], [false, 2]);
	file.saved = good;
	await d.attach(await file.open());
	same(await read, flat, "with the good file");
});

test("a larger size for the guest, and the identity of a saved machine", async () => {
	const { file, flat } = await makeBase(random(4)), dir = new ModelDir();
	let d = await openLayer(dir, file, { create: true });
	const device = new SegDevice(d), first = device.snapshotState();
	assert.equal(device.size, SIZE);
	await d.write(0, [dataOf(3, 0, 1)]);
	flat.set(dataOf(3, 0, 1));
	const { state, done } = device.snapshotSeal();
	await done;
	assert.notDeepEqual(state, first);
	assert.deepEqual(device.snapshotState(), state);
	device.close();
	d = await openLayer(dir, file);
	assert.deepEqual(new SegDevice(d).snapshotState(), state, "a start changes nothing");
	d.close();
	d = await openLayer(dir, file, { size: 4 * SIZE });
	assert.equal(d.size, 4 * SIZE);
	const last = dataOf(4, 4 * BLOCKS - 2, 2);
	await d.write(4 * SIZE - 2 * BLOCK, [last]);
	const got = await all(d);
	same(got.subarray(0, SIZE), flat, "the old part");
	assert.equal(Buffer.compare(got.subarray(4 * SIZE - 2 * BLOCK), last), 0);
	assert.ok(got.subarray(SIZE, 4 * SIZE - 2 * BLOCK).every((x) => !x));
	d.close();
});

test("a discard that only hides blocks of the base is a new state: two layers never have the same point then", async () => {
	const { file } = await makeBase(random(5)), base = await file.open(), points: string[] = [];
	const c = base.next(0), b = Math.log2(base.mask(c) & -base.mask(c));
	for (const twice of [false, true]) {
		const d = await openLayer(new ModelDir(), file, { create: true }), before = d.point;
		assert.deepEqual(before, base.head.point);
		await d.discard((c * 16 + b) * BLOCK, BLOCK);
		if (twice) await d.flush();
		assert.notDeepEqual(d.point, before);
		const m = await d.moment();
		points.push(JSON.stringify(m.point));
		m.end();
		// After a seal, the next discard is a new state again.
		const sealed = d.point;
		await d.discard(0, SIZE);
		assert.notDeepEqual(d.point, sealed);
	}
	assert.notEqual(points[0], points[1]);
});

test("a layer with a header of a newer program is refused as that, and nothing changes", async () => {
	const { file } = await makeBase(random(6)), dir = new ModelDir(), d = await openLayer(dir, file, { create: true }), { top } = d;
	const bytes = new Uint8Array(4096), far = 2 ** 40, c = top.codec, at = c.buffers[2]!;
	await top.read(far, [bytes]);
	new DataView(bytes.buffer).setUint32(12, 2, true);
	c.u8.set(bytes, at);
	new DataView(bytes.buffer).setUint32(8, c.hash(at + 12, 4096 - 12, 0), true);
	await top.write(far, [bytes]);
	await d.stop();
	await assert.rejects(openLayer(dir, file), { name: "UnsupportedDiskError" });
});

test("a layer with a damaged header: the start removes nothing", async () => {
	const { file } = await makeBase(random(7)), dir = new ModelDir(), d = await openLayer(dir, file, { create: true });
	await d.top.write(2 ** 40, [new Uint8Array(4096).fill(7)]);
	await d.stop();
	await (await dir.home().dir("ab".repeat(16), true)).open("super", true).then((f) => f.close());
	await assert.rejects(openLayer(dir, file), { name: "CorruptDiskError" });
	await new Promise((r) => setTimeout(r, 20));
	assert.equal((await dir.home().dirs()).length, 2);
});

test("a full host at the end of a save: the layer opens and reads, and its changes come after the header", async () => {
	for (const newer of [false, true]) {
		const { file, flat } = await makeBase(random(9)), dir = new ModelDir(), d = await openLayer(dir, file, { create: true }), old = file.saved;
		const data = dataOf(5000, 3, 2);
		await d.write(3 * BLOCK, [data]);
		flat.set(data, 3 * BLOCK);
		// Stop between the mark of the save and the new file.
		await assert.rejects(d.replaceBase(async (s) => {
			const saved = await save(s);
			return { id: (await new MemoryFile(saved).open()).id, place: async () => {
				file.saved = saved;
				dir.off = true;
				throw new Error("stop");
			} };
		}));
		dir.kill();
		if (!newer) file.saved = old;
		const quota = dir.quota, events: DiskEvent[] = [];
		dir.quota = dir.bytes;
		// The reserve gives no space here: the host takes nothing.
		const home = dir.home(), none = { ...home, dir: async (n: string, c: boolean) => {
			const be = await home.dir(n, c);
			return { ...be, open: async (f: string, m: boolean) => {
				const x = await be.open(f, m);
				return f.startsWith("seg-") ? { ...x, write: (b: Uint8Array, o: { at: number }) => {
					if (dir.quota !== quota) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
					return x.write(b, o);
				} } : x;
			} };
		} };
		const { disk } = await LayerDisk.open(none, { ...REF, create: false, size: SIZE + 64 * K, segment: SEGMENT }, await file.open(), { ...OPTS, onEvent: (e) => events.push(e), delay: async () => { await new Promise((r) => setImmediate(r)); } });
		assert.ok(events.some((e) => e.type === "space" && e.state === "stalled"));
		same((await all(disk)).subarray(0, SIZE), flat, "a full host");
		const next = dataOf(5001, 9, 1);
		let done = false;
		const wait = Promise.resolve(disk.write(9 * BLOCK, [next])).then(() => { done = true; });
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(done, false);
		dir.quota = quota;
		await wait;
		flat.set(next, 9 * BLOCK);
		assert.equal(disk.size, SIZE + 64 * K);
		same((await all(disk)).subarray(0, SIZE), flat, "after the wait");
		await disk.flush();
	}
});
