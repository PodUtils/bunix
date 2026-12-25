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
	// The guest gets no error: it waits until the network is back, or until the image is closed.
	const waits = check(im, net, 20 * CHUNK, 4096), last = Promise.resolve(im.read(30 * CHUNK, [new Uint8Array(512)]));
	last.catch(() => {});
	await new Promise((f) => setTimeout(f, 1500));
	assert.equal(im.waiting, 2);
	assert.ok(im.stuckMs > 1000 && im.stats().stuckMs > 1000, `${im.stuckMs}`);
	net.down = false;
	im.retry();
	await waits;
	im.close();
	await last.catch((e: unknown) => assert.equal(codeOf(e), "state"));
	assert.equal(im.waiting, 0);
	assert.equal(im.stuckMs, 0);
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
	assert.deepEqual([three.store.writes, three.store.count >= 2], [true, true]);
	three.close();
});

test("not more than six requests at a time, and those that the guest waits for come first", async () => {
	const d = new MemDir(rng(31)), net = new Net(), order: number[] = [];
	let now = 0, most = 0;
	const slow = httpSource("http://x/i", net.fetch), im = await open(d, net, { source: { piece: 2 * CHUNK, read: async (a: number, b: number, o: never) => {
		order.push(a / CHUNK);
		most = Math.max(most, ++now);
		await new Promise((r) => setTimeout(r, 20));
		return (now--, slow.read(a, b, o));
	} } });
	void im.fetchRange(0, 50);
	await check(im, net, 40 * CHUNK, 4096);
	assert.ok(most <= 6, `${most} at a time`);
	assert.ok(order.indexOf(40) <= 7, `the guest waited for ${order.indexOf(40)} others`);
	im.close();
});

test("a slow answer that breaks is tried again, and a closed image loads nothing more", async () => {
	const d = new MemDir(rng(32)), net = new Net();
	let tries = 0;
	const source = { read: async (a: number, b: number, { signal }: { signal: AbortSignal }) => {
		tries++;
		let at = a;
		const cut = tries === 1 ? a + 200_000 : b;
		return new ReadableStream<Uint8Array>({ async pull(c) {
			signal.throwIfAborted();
			await new Promise((r) => setTimeout(r, 40));
			if (at >= cut) return tries === 1 ? c.error(new TypeError("Failed to fetch")) : c.close();
			c.enqueue(net.data.slice(at, Math.min(cut, at += 20_000)));
		} });
	} }, im = await open(d, net, { source, waitMs: 300 });
	await check(im, net, 0, 4096);
	assert.equal(tries, 2);
	const left = im.fetchRange(20, 30);
	im.close();
	await left;
	assert.equal(im.store.has(29), false);
});

test("the image is complete only when each chunk was compared, also after a power cut", async () => {
	for (let seed = 0; seed < 6; seed++) {
		const d = new MemDir(rng(40 + seed)), net = new Net(), go = (im: CachedImage) => fetchRest(im, () => true, new AbortController().signal, () => false);
		let im = await open(d, net);
		assert.equal(im.store.complete, false);
		assert.equal(await go(im), true);
		im.close();
		d.crash(false);
		im = await open(d, net);
		assert.equal(im.store.complete, true, "it was durable");
		im.close();
		// The index has all entries, and the bytes of some chunks never came to the drive.
		d.bytes("chunks").fill(0, 3 * CHUNK, 5 * CHUNK);
		im = await open(d, net);
		await assert.doesNotReject(check(im, net, 0, SIZE - (SIZE % 512)));
		im.close();
		im = await open(d, net);
		assert.equal(im.store.complete, true, "the bad chunks came again");
		im.close();
	}
});

test("a full drive is asked again later", async () => {
	const d = new MemDir(rng(50)), net = new Net(), im = await open(d, net), real = performance.now.bind(performance);
	d.full = true;
	await check(im, net, 0, 4096);
	assert.equal(im.store.count, 0);
	d.full = false;
	performance.now = () => real() + 61_000;
	try {
		await check(im, net, 10 * CHUNK, 4096);
		assert.ok(im.store.count > 0);
	} finally {
		performance.now = real;
		im.close();
	}
});

test("a reader never gets the bytes of another chunk, whatever the writer does", async () => {
	const d = new MemDir(rng(60)), codec = () => new Codec(wasm), id = { sha256: "a".repeat(64), size: 20 * CHUNK }, put = (s: ChunkStore, c: number, v = c + 1) => (s.codec.raw.fill(v), s.store(c));
	const w = await ChunkStore.open(d, codec(), { id });
	for (let c = 0; c < 10; c++) put(w, c);
	const r = await ChunkStore.open(d, codec(), { id }), see = new Uint8Array(512);
	assert.equal(r.writes, false);
	assert.ok(r.load(3) && r.load(4));
	// Chunk 3 is damaged, and the writer sees it. New chunks come before the old one is there again.
	d.bytes("chunks").fill(0xff, 3 * CHUNK, 4 * CHUNK);
	assert.equal(w.load(3), false);
	for (let c = 10; c < 14; c++) put(w, c);
	put(w, 3);
	for (const c of [3, 4]) {
		r.read(c, 0, see);
		assert.ok(see.every((x) => x === c + 1), `chunk ${c} is ${see[0]}`);
	}
	w.close();
	// A writer for another image does not empty the store under the reader.
	const other = await ChunkStore.open(d, codec(), { id: { ...id, sha256: "b".repeat(64) } });
	assert.deepEqual([other.writes, other.count, put(other, 0, 99)], [false, 0, false]);
	r.read(4, 0, see);
	assert.ok(see.every((x) => x === 5));
	other.close();
	r.close();
	const later = await ChunkStore.open(d, codec(), { id: { ...id, sha256: "b".repeat(64) } });
	assert.deepEqual([later.writes, later.count], [true, 0]);
	later.close();
});

test("a reset cannot replace an image under a guest that has already read it", async () => {
	const d = new MemDir(), net = new Net(), writer = await open(d, net);
	await check(writer, net, 0, 512);
	const reader = await open(d, net, { ramBytes: CHUNK });
	try {
		await check(reader, net, 0, 512);
		reader.ram.shrink();
		assert.equal(reader.store.ready(0), true);
		const id = writer.identity;
		await assert.rejects(async () => writer.store.reset({ sha256: "b".repeat(64), size: SIZE }), { code: "disk-in-use" });
		assert.equal(writer.identity, id);
		net.down = true;
		await check(reader, net, 0, 512);
		await check(writer, net, 0, 512);
	} finally {
		reader.close();
		writer.close();
	}
});

test("two surviving readers finish the image with one writer after the first writer leaves", async () => {
	const d = new MemDir(), net = new Net(), writer = await open(d, net);
	const a = await open(d, net), b = await open(d, net);
	const stop = new AbortController(), jobs: Promise<boolean>[] = [];
	try {
		assert.deepEqual([a.store.writes, b.store.writes], [false, false]);
		await check(writer, net, 20 * CHUNK, 512);
		jobs.push(...[a, b].map((im) => fetchRest(im, () => true, stop.signal, () => false, 0)));
		writer.close();
		a.retry();
		b.retry();
		const until = performance.now() + 5000;
		while ((!a.store.complete || !b.store.complete) && performance.now() < until) await new Promise((r) => setTimeout(r, 20));
		assert.deepEqual([a.store.complete, b.store.complete], [true, true]);
		assert.equal(Number(a.store.writes) + Number(b.store.writes), 1);
		assert.equal(net.asked.get(20), 1, "the new writer found the first writer's chunk");
		net.down = true;
		await check(a, net, 0, SIZE);
		await check(b, net, 0, SIZE);
	} finally {
		stop.abort();
		writer.close();
		a.close();
		b.close();
		await Promise.all(jobs);
	}
});

for (const filled of [false, true]) test(`a guest opened before the first store head takes over, writer supplied a chunk=${filled}`, async t => {
	const d = new MemDir(), net = new Net(), writer = await ChunkStore.open(d, new Codec(wasm));
	t.after(() => writer.close());
	const guest = await open(d, net);
	t.after(() => guest.close());
	assert.deepEqual([guest.store.writes, guest.store.count], [false, 0]);
	if (filled) {
		await writer.reset(published(net.data).id);
		writer.codec.raw.set(net.data.subarray(0, CHUNK));
		assert.ok(writer.store(0));
		net.down = true;
		await check(guest, net, 5, 19);
		assert.equal(guest.store.writes, false);
	}
	writer.close();
	assert.ok(await guest.store.claim());
	guest.ram.shrink();
	await check(guest, net, 5, 19);
	assert.deepEqual([net.requests, guest.store.has(0)], [filled ? 0 : 1, true]);
});

test("a rejected list of chunk hashes leaves the previous image available offline", async () => {
	const d = new MemDir(), net = new Net(), first = await open(d, net);
	await check(first, net, 0, 512);
	first.close();
	await assert.rejects(open(d, net, { id: { sha256: "b".repeat(64), size: SIZE }, hashes: new Uint8Array(1) }), { code: "content-damaged" });
	const again = await open(d, net);
	try {
		assert.ok(again.store.has(0), "opening the invalid image kept the stored chunk");
		net.down = true;
		await check(again, net, 0, 512);
	} finally {
		again.close();
	}
});

test("a source of whole pieces is asked for each piece once, also when a part of it is here", async () => {
	let syncs = 0;
	const d = Object.assign(new MemDir(rng(11)), { syncNames: async () => { syncs++; } }), net = new Net(), piece = 4 * CHUNK, asked: number[] = [];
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
	im = await open(d, net, { source: from(net), idleMs: 60_000 });
	await Promise.all([check(im, net, 4 * CHUNK + 1, 1), check(im, net, 7 * CHUNK - 5, 10), check(im, net, SIZE - 1, 1)]);
	const first = [...asked];
	assert.deepEqual([...new Set(first)].sort(), [...first].sort(), "a piece was fetched two times");
	for (let off = 0; off < SIZE; off += 512 * 1024) await check(im, net, off, Math.min(512 * 1024, SIZE - off));
	assert.equal(new Set(asked).size, asked.length);
	assert.equal(im.store.count, im.store.chunks);
	assert.equal(im.store.complete, false);
	assert.equal(await im.store.finish(), true);
	assert.equal(syncs, 1);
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
	im.close();
	// While all bytes are wrong the guest waits: nothing of them is in its memory or in the store.
	const two = await open(new MemDir(rng(9)), net, { ...published(good), waitMs: 300 }), out = new Uint8Array(512).fill(0xee), read = two.read(40 * CHUNK, [out]) as Promise<void>;
	await new Promise((f) => setTimeout(f, 1200));
	assert.equal(two.waiting, 1);
	assert.ok(two.stats().refused > 1, "asked again");
	assert.ok(out.every((b) => b === 0xee));
	assert.equal(two.store.has(40), false);
	assert.ok(two.stuckMs > 1000);
	two.retry();
	assert.ok(two.stuckMs < 500, "a sentence of the page does not come back at once");
	net.data = good;
	two.retry();
	await read;
	assert.deepEqual(Buffer.from(out), Buffer.from(good.subarray(40 * CHUNK, 40 * CHUNK + 512)));
	two.close();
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
			if (!s.id || r() < 0.1) await s.reset({ size, sha256: String(++version) });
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

test("a full drive never makes the store throw, also when it writes its head", async () => {
	const codec = new Codec(codecWasm()), id = { sha256: "f".repeat(64), size: 3 * CHUNK };
	for (const by of ["", "list"]) {
		let syncs = 0;
		const d = Object.assign(new MemDir(), { syncNames: async () => { syncs++; } }), fill = await ChunkStore.open(d, codec, { id, by: "list" });
		codec.raw.fill(1);
		assert.ok(fill.store(0) && fill.store(1));
		fill.close();
		const s = await ChunkStore.open(d, codec, { id, by });
		assert.ok(s.load(0) && s.load(1));
		// The last chunk: the data, the entry, two flushes, and then the head.
		const steps: boolean[] = [];
		for (let fuse = 0; fuse < 9; fuse++) {
			d.fuse = fuse;
			codec.raw.fill(1);
			steps.push(s.store(2));
			d.fuse = Infinity;
			if (steps.at(-1)) break;
			// The drive counts as full for some time.
			s.retry();
		}
		assert.ok(steps.at(-1), JSON.stringify(steps));
		assert.equal(s.flush(), true);
		assert.equal(s.complete, false);
		assert.equal(await s.finish(), true);
		assert.equal(syncs, 1);
		assert.equal(s.complete, true);
		s.close();
	}
});
