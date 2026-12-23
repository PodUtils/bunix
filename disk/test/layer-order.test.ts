// SPDX-License-Identifier: 0BSD
// Layers: changes that wait for the header, and a file that comes back at a
// difficult time.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backend, Home, SyncFile } from "../src/backend.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { stageImport, switchDisk } from "../src/home.ts";
import { exportDisk } from "../src/image.ts";
import { LayerDisk } from "../src/layer.ts";
import { FAR } from "../src/layer-head.ts";
import { IndexWriter, PackFile, type Bytes } from "../src/pack-file.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";

const K = 1024, BLOCKS = 256, SIZE = BLOCKS * BLOCK, SEGMENT = 192 * K, REF = { machine: "m" };
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 6, ckptBytes: 96 * K };
const full = () => Object.assign(new Error("full"), { name: "QuotaExceededError" });
const turns = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const wrap = (home: Home, name: (n: string) => boolean, w: (f: SyncFile) => SyncFile): Home => {
	const be = (b: Backend): Backend => ({ ...b, open: async (n, c) => (name(n) ? w(await b.open(n, c)) : b.open(n, c)) });
	return { ...home, top: be(home.top), dir: async (n, c) => be(await home.dir(n, c)) };
};
const mem = (b: Uint8Array, s: { away: boolean }): Bytes => ({ size: b.length, read: async (at, n) => {
	await turns(1);
	if (s.away) throw Object.assign(new Error("gone"), { name: "NotReadableError" });
	return b.slice(at, at + n);
} });
async function save(d: Parameters<typeof exportDisk>[0]) {
	const index = new IndexWriter(), parts: Uint8Array[] = [];
	for await (const p of exportDisk(d, { onRecord: index.add }) as unknown as AsyncIterable<Uint8Array>) parts.push(p);
	const pack = new Uint8Array(Buffer.concat(parts)), idx = index.bytes(), state = { away: false };
	return { pack, state, open: () => PackFile.open(mem(pack, state), mem(idx, state)) };
}
async function makeBase() {
	const d = await SegDisk.open(new ModelDir().mount(), { ...OPTS, create: true });
	await d.format({ size: SIZE, segment: SEGMENT, identity: "the image" });
	await d.write(0, [dataOf(1000, 0, 32)]);
	return save(d);
}
/** The host takes no write into the segments while `s.full` is true. */
const slow = (dir: ModelDir, s: { full: boolean }) => wrap(dir.home(), (n) => n.startsWith("seg-"), (x) => ({ ...x, write: (b, o) => {
	if (s.full) throw full();
	return x.write(b, o);
} }));

/** A new layer on this file. */
const fresh = async (dir: ModelDir, file: { open: () => Promise<PackFile> }) =>
	(await LayerDisk.open(dir.home(), { ...REF, create: true, size: 0, segment: SEGMENT }, await file.open(), OPTS)).disk;

test("an unaligned write during the wait for the header keeps the write before it", async () => {
	const file = await makeBase(), dir = new ModelDir(), s = { full: false };
	const { disk: d } = await LayerDisk.open(dir.home(), { ...REF, create: true, size: 0, segment: SEGMENT }, await file.open(), OPTS);
	await d.stop();
	dir.kill();
	s.full = true;
	const { disk } = await LayerDisk.open(slow(dir, s), { ...REF, create: false, size: SIZE + 64 * K, segment: SEGMENT }, await file.open(), { ...OPTS, delay: async () => { await turns(1); } });
	const a = dataOf(5000, 3, 1), one = new Uint8Array(512).fill(0x77);
	const w1 = disk.write(3 * BLOCK, [a]), w2 = disk.write(3 * BLOCK + 512, [one]);
	await turns(30);
	s.full = false;
	await Promise.all([w1, w2]);
	const want = a.slice(), got = new Uint8Array(BLOCK);
	want.set(one, 512);
	await disk.read(3 * BLOCK, [got]);
	assert.equal(Buffer.compare(got, want), 0, "the first write is lost");
});

test("the file of a finished save comes back while the header waits", async () => {
	const file = await makeBase(), dir = new ModelDir(), s = { full: false };
	const { disk: d } = await LayerDisk.open(dir.home(), { ...REF, create: true, size: 0, segment: SEGMENT }, await file.open(), OPTS);
	await d.write(3 * BLOCK, [dataOf(5000, 3, 1)]);
	let next!: Awaited<ReturnType<typeof save>>;
	await assert.rejects(d.replaceBase(async (src) => {
		next = await save(src);
		return { id: (await next.open()).id, place: async () => { dir.off = true; throw new Error("stop"); } };
	}));
	dir.kill();
	s.full = true;
	let lost = 0;
	const { disk } = await LayerDisk.open(slow(dir, s), { ...REF, create: false, size: 0, segment: SEGMENT }, await next.open(), { ...OPTS, onLost: () => { lost++; }, delay: async () => { await turns(1); } });
	next.state.away = true;
	const got = new Uint8Array(BLOCK), read = Promise.resolve(disk.read(5 * BLOCK, [got]));
	await turns(30);
	assert.equal(lost, 1, "the file is away");
	next.state.away = false;
	disk.attach(await next.open());
	await read;
	assert.equal(Buffer.compare(got, dataOf(1000, 0, 32).subarray(5 * BLOCK, 6 * BLOCK)), 0);
	// The page can close a disk that still waits for space. Its first write then ends with an error, and nothing goes on.
	const late = assert.rejects(Promise.resolve(disk.write(0, [new Uint8Array(BLOCK)])));
	disk.close();
	await late;
	const calls = dir.calls;
	await turns(50);
	assert.equal(dir.calls, calls);
});

test("a switch to the current layer with a damaged header removes no other disk", async () => {
	const file = await makeBase(), dir = new ModelDir();
	const { disk: d } = await LayerDisk.open(dir.home(), { ...REF, create: true, size: 0, segment: SEGMENT }, await file.open(), OPTS);
	await d.top.write(FAR, [new Uint8Array(BLOCK).fill(7)]);
	await d.stop();
	dir.kill();
	const cur = (await dir.home().dirs())[0]!;
	const plain = await SegDisk.open(new ModelDir().mount(), { ...OPTS, create: true });
	await plain.format({ size: SIZE, segment: SEGMENT, identity: "x" });
	const other = await stageImport(dir.home(), REF, new Blob([(await save(plain)).pack as never]).stream() as ReadableStream<Uint8Array>, { segment: SEGMENT, batch: 3 });
	const before = (await dir.home().dirs()).length;
	await switchDisk(dir.home(), REF, cur, 0).catch(() => {});
	await turns(30);
	assert.equal((await dir.home().dirs()).length, before, `${other.dir} was removed for a layer that does not open`);
});

test("small changes of one block at the same time: each of them stays", async () => {
	const file = await makeBase(), d = await fresh(new ModelDir(), file), want = dataOf(1000, 0, 32).slice(0, 8 * BLOCK);
	for (let round = 0; round < 20; round++) {
		const all: unknown[] = [];
		for (let i = 0; i < 12; i++) {
			const off = (round * 7 + i * 5) % 60 * 512, len = [512, 1024, BLOCK][i % 3]!, at = len === BLOCK ? off - off % BLOCK : off, data = new Uint8Array(len).fill(round * 12 + i + 1);
			want.set(data, at);
			all.push(d.write(at, [data]));
		}
		await Promise.all(all);
		const got = new Uint8Array(want.length);
		await d.read(0, [got]);
		assert.equal(Buffer.compare(got, want), 0, `round ${round}`);
	}
});

test("a save that put its file in place and then failed: the changes after it are right on both files", async () => {
	for (const newer of [false, true]) {
		const file = await makeBase(), dir = new ModelDir(), d = await fresh(dir, file), a = dataOf(5000, 100, 1), b = dataOf(5001, 100, 1);
		// The old file has nothing in this block, the new one has.
		await d.write(100 * BLOCK, [a]);
		let next!: Awaited<ReturnType<typeof save>>;
		await assert.rejects(d.replaceBase(async (src) => {
			next = await save(src);
			return { id: (await next.open()).id, place: async () => { throw new Error("stop"); } };
		}), /stop/);
		if (newer) d.attach(await next.open());
		await d.write(100 * BLOCK, [b]);
		await d.flush();
		// The disk does not know which file is there: without this, a next save could forget it.
		if (!newer) {
			await assert.rejects(d.replaceBase(async () => assert.fail("a save")), /attach the file/);
			d.attach(await file.open());
		}
		// One more save, which stops before its file is in place.
		await assert.rejects(d.replaceBase(async (src) => ({ id: (await (await save(src)).open()).id, place: async () => { throw new Error("stop"); } })), /stop/);
		await d.stop();
		const got = new Uint8Array(BLOCK), again = (await LayerDisk.open(dir.home(), { ...REF, create: false, size: 0, segment: SEGMENT }, await (newer ? next : file).open(), OPTS)).disk;
		await again.read(100 * BLOCK, [got]);
		assert.equal(Buffer.compare(got, b), 0, newer ? "on the new file" : "on the old file");
		await again.stop();
	}
	// The case that a crash hides: the file is there, but this session goes on with the old one.
	const file = await makeBase(), dir = new ModelDir(), d = await fresh(dir, file), b = dataOf(5001, 100, 1), got = new Uint8Array(BLOCK);
	await d.write(100 * BLOCK, [dataOf(5000, 100, 1)]);
	let next!: Awaited<ReturnType<typeof save>>;
	await assert.rejects(d.replaceBase(async (src) => {
		next = await save(src);
		return { id: (await next.open()).id, place: async () => { throw new Error("stop"); } };
	}), /stop/);
	await d.write(100 * BLOCK, [b]);
	await d.stop();
	const again = (await LayerDisk.open(dir.home(), { ...REF, create: false, size: 0, segment: SEGMENT }, await next.open(), OPTS)).disk;
	await again.read(100 * BLOCK, [got]);
	assert.equal(Buffer.compare(got, b), 0);
});

test("a small write that waits for the file of the user holds back only the changes of its own block", async () => {
	const file = await makeBase(), d = await fresh(new ModelDir(), file), want = dataOf(1000, 0, 32).slice(5 * BLOCK, 6 * BLOCK);
	file.state.away = true;
	let small = false, same = false;
	const a = Promise.resolve(d.write(5 * BLOCK + 512, [new Uint8Array(512).fill(1)])).then(() => { small = true; });
	const b = Promise.resolve(d.write(5 * BLOCK + 1024, [new Uint8Array(512).fill(2)])).then(() => { same = true; });
	await d.write(100 * BLOCK, [dataOf(7, 100, 1)]);
	await turns(20);
	assert.deepEqual([small, same], [false, false]);
	file.state.away = false;
	d.attach(await file.open());
	await Promise.all([a, b]);
	want.fill(1, 512, 1024).fill(2, 1024, 1536);
	const got = new Uint8Array(BLOCK);
	await d.read(5 * BLOCK, [got]);
	assert.equal(Buffer.compare(got, want), 0);
});

test("no change of the guest goes to the top before the first write of the header is complete", async () => {
	const file = await makeBase(), dir = new ModelDir(), s = { full: false };
	await (await fresh(dir, file)).stop();
	dir.kill();
	s.full = true;
	const { disk } = await LayerDisk.open(slow(dir, s), { ...REF, create: false, size: SIZE + 64 * K, segment: SEGMENT }, await file.open(), { ...OPTS, delay: async () => { await turns(1); } });
	const write = disk.top.write.bind(disk.top), seen: unknown[] = [];
	disk.top.write = (off, views) => {
		seen.push(off);
		return write(off, views);
	};
	const wait = Promise.all([disk.write(3 * BLOCK, [dataOf(5, 3, 1)]), disk.discard(9 * BLOCK, BLOCK)]);
	await turns(30);
	assert.equal(seen.length, 0);
	s.full = false;
	await wait;
	assert.ok(seen.includes(3 * BLOCK));
	assert.equal(disk.size, SIZE + 64 * K);
	await disk.stop();
});
