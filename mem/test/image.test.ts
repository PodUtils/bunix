// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { ChunkStore, CHUNK } from "../src/chunkstore.ts";
import { Codec } from "../src/codec.ts";
import { codeOf } from "../src/codes.ts";
import { CachedImage, CHUNK_HASH, httpSource, type ImageSource } from "../src/image.ts";
import { fetchRest } from "../src/prefetch.ts";
import { codecWasm, Crash, MemDir, rng } from "./util.ts";

const wasm = codecWasm();
const SIZE = 9 * 1048576 + 12345 * 512;

/** A server with one image: it counts requests and can fail, cut or change its answers. */
class Net {
	data = new Uint8Array(randomBytes(SIZE));
	etag = '"1"';
	requests = 0;
	/** Chunk -> how often it was asked for. */
	asked = new Map<number, number>();
	down = false;
	/** Return the number of bytes after which the answer breaks, or Infinity. */
	cut: () => number = () => Infinity;
	fetch: typeof fetch = async (_u, init) => {
		await new Promise((r) => setTimeout(r, 1));
		if (this.down) throw new TypeError("Failed to fetch");
		this.requests++;
		const m = /bytes=(\d+)-(\d+)/.exec((init!.headers as Record<string, string>).range!)!;
		const from = Number(m[1]), to = Math.min(Number(m[2]) + 1, this.data.length);
		if (to - from > 1) for (let c = Math.floor(from / CHUNK); c * CHUNK < to; c++) this.asked.set(c, (this.asked.get(c) ?? 0) + 1);
		const limit = this.cut(), body = this.data.slice(from, to);
		let at = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(c) {
				if (at >= limit) return c.error(new TypeError("cut"));
				if (at >= body.length) return c.close();
				const n = Math.min(body.length - at, 70_001);
				c.enqueue(body.slice(at, at + n));
				at += n;
			},
		});
		return new Response(stream, { status: 206, headers: { "content-range": `bytes ${from}-${to - 1}/${this.data.length}`, etag: this.etag } });
	};
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest();
/** What a publisher says about an image: its hash, its size, and a hash for each chunk. */
function published(data: Uint8Array): { id: { sha256: string; size: number }; hashes: Uint8Array } {
	const hashes = new Uint8Array(Math.ceil(data.length / CHUNK) * CHUNK_HASH);
	for (let c = 0; c * CHUNK < data.length; c++) hashes.set(sha(data.subarray(c * CHUNK, (c + 1) * CHUNK)).subarray(0, CHUNK_HASH), c * CHUNK_HASH);
	return { id: { sha256: sha(data).toString("hex"), size: data.length }, hashes };
}
const open = (d: MemDir, net: Net, o: object = {}) => CachedImage.open({ ...published(net.data), source: httpSource("http://x/i", net.fetch), dir: d, codec: new Codec(wasm), idleMs: 30, waitMs: 3000, ...o });

/** Read at `off` in views of odd sizes and compare. */
async function check(im: CachedImage, net: Net, off: number, len: number): Promise<void> {
	const cut = Math.floor(len / 3), views = [new Uint8Array(cut), new Uint8Array(len - cut)];
	await im.read(off, views);
	assert.equal(Buffer.compare(Buffer.concat(views), net.data.subarray(off, off + len)), 0, `bytes at ${off}`);
}

// Chromium takes no view of a buffer that can grow. Node does, so this test says no in its place.
const digest = crypto.subtle.digest.bind(crypto.subtle);
crypto.subtle.digest = async (how, b) => {
	if (((ArrayBuffer.isView(b) ? b.buffer : b) as ArrayBuffer).resizable) throw new TypeError("The provided ArrayBufferView value must not be resizable.");
	return digest(how, b);
};

test("random reads are correct, single flight, and stay in the RAM limit", async () => {
	const r = rng(3), d = new MemDir(r), net = new Net(), im = await open(d, net, { ramBytes: 4 * CHUNK });
	await Promise.all(Array.from({ length: 200 }, async () => {
		const len = 512 * (1 + Math.floor(r() * 1024)), off = 512 * Math.floor(r() * ((SIZE - len) / 512));
		await check(im, net, off, len);
		assert.ok(im.ram.bytes <= 4 * CHUNK);
	}));
	for (const [c, n] of net.asked) assert.equal(n, 1, `chunk ${c} was fetched ${n} times`);
	await new Promise((f) => setTimeout(f, 400));
	assert.equal(im.ram.bytes, 0, "the RAM cache is empty when idle");
	await check(im, net, 0, 4096);
	im.close();
});

test("the second visit uses no network, and works offline", async () => {
	const d = new MemDir(rng(4)), net = new Net();
	let im = await open(d, net);
	assert.equal(await fetchRest(im, () => true, new AbortController().signal, () => false), true);
	im.close();
	d.crash(true);
	net.down = true;
	const before = net.requests;
	im = await open(d, net);
	for (let off = 0; off < SIZE; off += 512 * 1024) await check(im, net, off, Math.min(512 * 1024, SIZE - off));
	assert.equal(net.requests, before);
	assert.equal(im.stats().netBytes, 0);
	im.close();
});

test("an incomplete store works offline for what it has, and waits for the rest", async () => {
	const d = new MemDir(rng(5)), net = new Net();
	let im = await open(d, net);
	await check(im, net, 0, 4096);
	im.close();
	net.down = true;
	im = await open(d, net);
	await check(im, net, 0, 4096);
	const later = check(im, net, 6 * CHUNK, 4096);
	setTimeout(() => (net.down = false), 300);
	await later;
	net.down = true;
	const im2 = new Uint8Array(512);
	await assert.rejects(async () => im.read(20 * CHUNK, [im2]), (e: unknown) => codeOf(e) === "content-offline");
	im.close();
});

test("Save-Data stops the background fetch, and reads go on", async () => {
	const d = new MemDir(rng(6)), net = new Net(), im = await open(d, net), ac = new AbortController();
	const p = fetchRest(im, () => true, ac.signal, () => true);
	await new Promise((f) => setTimeout(f, 100));
	assert.equal(im.store.count, 0);
	await check(im, net, 0, 4096);
	ac.abort();
	im.close();
	await p;
});

test("broken answers are repeated, and no wrong byte gets through", async () => {
	const r = rng(7), d = new MemDir(r), net = new Net();
	net.cut = () => (r() < 0.4 ? Math.floor(r() * 600_000) : Infinity);
	const im = await open(d, net, { waitMs: 20_000 });
	for (let i = 0; i < 12; i++) await check(im, net, 512 * Math.floor(r() * (SIZE / 512 - 1000)), 512_000);
	im.close();
});

test("another address of the same image keeps the store", async () => {
	const d = new MemDir(rng(8)), net = new Net();
	let im = await open(d, net);
	assert.equal(await fetchRest(im, () => true, new AbortController().signal, () => false), true);
	const id = im.identity;
	im.close();
	const before = net.requests;
	im = await open(d, net, { source: httpSource("https://mirror.example/other/place", net.fetch) });
	assert.equal(im.identity, id);
	for (let off = 0; off < SIZE; off += 512 * 1024) await check(im, net, off, Math.min(512 * 1024, SIZE - off));
	assert.equal(net.requests, before);
	im.close();
	// Another image is another content: nothing of the old one is used.
	net.data = new Uint8Array(randomBytes(SIZE));
	im = await open(d, net);
	assert.notEqual(im.identity, id);
	assert.equal(im.store.count, 0);
	await check(im, net, 0, 4096);
	im.close();
});

test("two machines with one image: the first one writes, and the second one reads what is there", async () => {
	const d = new MemDir(rng(21)), net = new Net(), one = await open(d, net);
	await check(one, net, 0, 4096);
	const two = await open(d, net), before = net.requests;
	assert.deepEqual([one.store.writes, two.store.writes], [true, false]);
	await check(two, net, 0, 4096);
	assert.equal(net.requests, before, "the chunk of the first machine");
	await check(two, net, 20 * CHUNK, 4096);
	assert.equal(two.store.count, 1, "the second one keeps nothing");
	await check(one, net, 40 * CHUNK, 4096);
	one.close();
	two.close();
	const three = await open(d, net);
	assert.deepEqual([three.store.writes, three.store.count], [true, 2]);
	three.close();
});

test("a source of whole pieces is asked for each piece once, also when a part of it is here", async () => {
	const d = new MemDir(rng(11)), net = new Net(), piece = 4 * CHUNK, asked: number[] = [];
	const from = (n: Net): ImageSource => {
		const s = httpSource("http://x/i", n.fetch);
		return { piece, read: (a, b, o) => {
			assert.ok(a % piece === 0 && b === Math.min(SIZE, a + piece), `bytes ${a} to ${b}`);
			asked.push(a / piece);
			return s.read(a, b, o);
		} };
	};
	// The first chunks came from a source of ranges.
	let im = await open(d, net);
	await check(im, net, 5 * CHUNK, 4096);
	im.close();
	im = await open(d, net, { source: from(net) });
	await Promise.all([check(im, net, 4 * CHUNK + 1, 1), check(im, net, 7 * CHUNK - 5, 10), check(im, net, SIZE - 1, 1)]);
	const first = [...asked];
	assert.deepEqual([...new Set(first)].sort(), [...first].sort(), "a piece was fetched two times");
	for (let off = 0; off < SIZE; off += 512 * 1024) await check(im, net, off, Math.min(512 * 1024, SIZE - off));
	assert.equal(new Set(asked).size, asked.length);
	assert.equal(im.store.complete, true);
	im.close();
	await assert.rejects(open(d, net, { source: { piece: CHUNK + 1, read: from(net).read } }), { code: "content-damaged" });
});

test("wrong bytes of a server never reach the guest, and right ones do later", async () => {
	const d = new MemDir(rng(8)), net = new Net(), im = await open(d, net, { waitMs: 8000 });
	const good = net.data, at = 30 * CHUNK + 777;
	net.data = good.slice();
	net.data[at]! ^= 1;
	const got = new Uint8Array(512);
	setTimeout(() => (net.data = good), 700);
	await im.read(Math.floor(at / 512) * 512, [got]);
	assert.deepEqual(Buffer.from(got), Buffer.from(good.subarray(Math.floor(at / 512) * 512, Math.floor(at / 512) * 512 + 512)));
	assert.ok(im.stats().refused > 0);
	net.data = good.slice();
	net.data[40 * CHUNK]! ^= 1;
	await assert.rejects((await open(new MemDir(rng(9)), { ...net, fetch: net.fetch } as Net, { ...published(good), waitMs: 300 })).read(40 * CHUNK, [new Uint8Array(512)]) as Promise<void>, { code: "content-damaged" });
	im.close();
});

test("a crash at any point never gives a wrong chunk", async () => {
	const r = rng(9);
	let kept = 0, bad = 0;
	const d = new MemDir(r), codec = new Codec(wasm), size = 40 * CHUNK - 512;
	let version = 0;
	const byte = (v: number, c: number) => (v * 31 + c * 7) & 255;
	for (let round = 0; round < 300; round++) {
		d.fuse = Infinity;
		const s = await ChunkStore.open(d, codec);
		if (s.id) version = Number(s.id.sha256);
		for (let c = 0; c < s.chunks; c++) {
			if (!s.has(c) || !s.load(c)) continue;
			assert.ok(codec.raw.subarray(0, s.length(c)).every((x) => x === byte(version, c)), `round ${round}, chunk ${c}`);
			kept++;
		}
		bad += s.bad;
		d.fuse = Math.floor(r() * 50);
		try {
			if (!s.id || r() < 0.1) s.reset({ size, sha256: String(++version) });
			for (;;) {
				const c = Math.floor(r() * s.chunks);
				if (s.has(c)) {
					d.fuse--;
					if (d.fuse < 0) break;
					continue;
				}
				codec.raw.fill(byte(version, c));
				if (!s.store(c)) break;
				if (r() < 0.1) s.flush();
			}
		} catch (e) {
			assert.ok(e instanceof Crash);
		}
		d.crash(r() < 0.3);
	}
	console.log(`# ${kept} chunks were good after a crash, ${bad} were found bad`);
	assert.ok(kept > 500 && bad > 20);
});
