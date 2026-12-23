// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { ChunkStore, CHUNK } from "../src/chunkstore.ts";
import { Codec } from "../src/codec.ts";
import { CachedImage } from "../src/image.ts";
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
		if (this.down) throw new TypeError("no network");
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

const open = (d: MemDir, net: Net, o: object = {}) => CachedImage.open({ url: "http://x/i", dir: d, codec: new Codec(wasm), fetch: net.fetch, idleMs: 30, waitMs: 3000, ...o });

/** Read at `off` in views of odd sizes and compare. */
async function check(im: CachedImage, net: Net, off: number, len: number): Promise<void> {
	const cut = Math.floor(len / 3), views = [new Uint8Array(cut), new Uint8Array(len - cut)];
	await im.read(off, views);
	assert.equal(Buffer.compare(Buffer.concat(views), net.data.subarray(off, off + len)), 0, `bytes at ${off}`);
}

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
	await assert.rejects(async () => im.read(20 * CHUNK, [im2]), /no network/);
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

test("a new image on the server empties the store at the next open, and is refused in between", async () => {
	const d = new MemDir(rng(8)), net = new Net();
	let im = await open(d, net, { waitMs: 200 });
	await check(im, net, 0, 4096);
	const id = im.identity;
	net.data = new Uint8Array(randomBytes(SIZE));
	net.etag = '"2"';
	await assert.rejects(async () => im.read(30 * CHUNK, [new Uint8Array(512)]), /changed/);
	assert.equal(im.changed, true);
	im.close();
	im = await open(d, net);
	assert.notEqual(im.identity, id);
	await check(im, net, 0, 4096);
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
		if (s.id) version = Number(s.id.validator);
		for (let c = 0; c < s.chunks; c++) {
			if (!s.has(c) || !s.load(c)) continue;
			assert.ok(codec.raw.subarray(0, s.length(c)).every((x) => x === byte(version, c)), `round ${round}, chunk ${c}`);
			kept++;
		}
		bad += s.bad;
		d.fuse = Math.floor(r() * 50);
		try {
			if (!s.id || r() < 0.1) s.reset({ url: "u", size, validator: String(++version) });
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
