// SPDX-License-Identifier: 0BSD
// Faults of a save that an outside review found (snapfile.ts, snappart.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChunkStore, CHUNK } from "../src/chunkstore.ts";
import { Codec, PAGE } from "../src/codec.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { codecWasm, Crash, MemDir, rng } from "./util.ts";

const wasm = codecWasm();
const open = (d: MemDir, codec = new Codec(wasm)) => SnapFile.open(d, codec);
const memory = (pages: number, v = 1) => new Uint8Array(pages * PAGE).fill(v);
const back = async (s: SnapFile, bytes: number) => {
	const dst = new Uint8Array(bytes);
	await s.load(dst, 0);
	return dst;
};
/** The JSON of the head in a slot. */
const head = (b: Uint8Array, slot: number) => {
	const at = slot * 4096, n = new DataView(b.buffer, b.byteOffset + at).getUint32(16, true);
	return JSON.parse(new TextDecoder().decode(b.subarray(at + 32, at + 32 + n))) as { meta: number };
};

test("after a head that perhaps came to the disk, no other save uses its frames", async () => {
	for (let fuse = 1; fuse < 12; fuse++) for (let more = 0; more < 8; more++) for (const kill of [true, false]) {
		const d = new MemDir(rng(fuse * 100 + more)), a = memory(3), b = a.slice(), c = a.slice(), want = new Map([["A", a], ["B", b], ["C", c]]);
		b[0] = 2;
		c[PAGE] = 3;
		let s = await open(d);
		await s.save(a, undefined, "A");
		// The save fails at this call, for example in the flush of its head, and the next one begins at once.
		d.fuse = fuse;
		const good = await s.save(b, undefined, "B", { quick: true }).then(() => true, (e) => { assert.ok(e instanceof Crash); return false; });
		d.fuse = more;
		const last = await s.save(c, undefined, "C", { quick: true }).then(() => true, () => false);
		d.crash(kill);
		s = await open(d);
		const tag = s.meta<string>()!;
		assert.ok(want.has(tag) && (!last || tag === "C") && (!good || tag !== "A"), `calls ${fuse}, ${more}: ${tag}`);
		await s.verify();
		assert.deepEqual(await back(s, a.length), want.get(tag), `calls ${fuse}, ${more}: ${tag}`);
		s.close();
	}
});

test("a load that ends after a save does not bring old hashes back", async () => {
	const d = new MemDir(), s = await open(d), a = memory(1024), b = a.slice();
	b[0] = 2;
	await s.save(a, undefined, "A");
	const loading = s.load(new Uint8Array(a.length), 0);
	await s.save(b, undefined, "B", { quick: true });
	await loading;
	await s.save(a, undefined, "C", { quick: true });
	assert.deepEqual(await back(s, a.length), a);
	s.close();
});

test("the older head in a file counts when the meta block of the newer one is damaged", async () => {
	const d = new MemDir(), m = memory(2);
	let s = await open(d);
	await s.save(m, undefined, "A");
	m[0] = 2;
	await s.save(m, undefined, "B");
	s.close();
	const bytes = FILES.map((f) => d.bytes(f)).find((b) => b.length > 8192)!, newest = [0, 1].map((n) => head(bytes, n).meta).sort((x, y) => y - x)[0]!;
	bytes[newest]! ^= 1;
	s = await open(d);
	assert.equal(s.meta(), "A");
	assert.deepEqual(await back(s, m.length), memory(2));
	s.close();
});

test("the check before the memory goes away sees each part, and each wrong page", async () => {
	const d = new MemDir(), s = await open(d), m = memory(2);
	await s.save(m, undefined, "A");
	FILES.map((f) => d.bytes(f)).find((b) => b.length > 8192)![8192 + 544]! ^= 1;
	await s.save(m, undefined, "B", { quick: true });
	await assert.rejects(s.verify(), /damaged/);
	// Wrong bytes with a right checksum: the pages are compared with the memory.
	const codec = new Codec(wasm), t = await open(new MemDir(), codec), real = codec.compress.bind(codec);
	codec.compress = (n) => {
		codec.raw[5]! ^= 1;
		return real(n);
	};
	await t.save(memory(4), undefined, "A");
	await assert.rejects(t.verify(), /not the one of the memory/);
	await assert.rejects(t.verify(undefined, false), /not the one of the memory/);
	s.close();
	t.close();
});

test("a file of another version is not empty, and only a clear on purpose removes it", async () => {
	for (const change of [(b: Uint8Array) => b.set(new TextEncoder().encode("BXSNAPH1"), 4096), (b: Uint8Array) => b.set([9], 4096 + 8), (b: Uint8Array) => b.set([1], 4096 + 12)]) {
		const d = new MemDir(), codec = new Codec(wasm);
		let s = await open(d, codec);
		await s.save(memory(1), undefined, "newer");
		s.close();
		const name = FILES.find((f) => d.bytes(f).length > 8192)!, b = d.bytes(name), at = [0, 4096].find((o) => b[o])!;
		b.copyWithin(4096, at, at + 4096);
		b.fill(0, 0, 4096);
		change(b);
		const dv = new DataView(b.buffer, b.byteOffset + 4096), n = dv.getUint32(16, true);
		dv.setBigUint64(24, codec.hash(b.slice(4096 + 32, 4096 + 32 + n), codec.hash(b.slice(4096 + 8, 4096 + 24))), true);
		const was = b.slice();
		s = await open(d);
		assert.deepEqual([s.present, s.foreign], [false, true]);
		s.clear();
		s.trim();
		assert.deepEqual(d.bytes(name), was);
		// A save goes to the other file, and the two can be there.
		await s.save(memory(1, 7), undefined, "ours");
		assert.deepEqual(d.bytes(name), was);
		s.clear(true);
		assert.deepEqual([s.present, s.foreign], [false, false]);
		s.close();
	}
});

test("the image that arrives during a save changes no saved page, also with one codec for both", async () => {
	const codec = new Codec(wasm), snap = await open(new MemDir(), codec), store = await ChunkStore.open(new MemDir(), codec, { id: { sha256: "a".repeat(64), size: 64 * CHUNK } });
	const pages = 20_000, mem = new Uint8Array(pages * PAGE);
	for (let p = 0; p < pages; p++) mem.fill(1 + p % 250, p * PAGE, (p + 1) * PAGE);
	await snap.save(mem, undefined, { n: 1 });
	mem.fill(251, 0, PAGE);
	let run = true, c = 0;
	const download = (async () => {
		while (run) {
			codec.raw.fill(0xee);
			store.store(c++ % 64);
			await new Promise((r) => setImmediate(r));
		}
	})();
	try {
		await snap.save(mem, undefined, { n: 2 });
		await snap.verify();
	} finally {
		run = false;
		await download;
	}
	assert.equal(Buffer.compare(await back(snap, mem.length), mem), 0);
});
