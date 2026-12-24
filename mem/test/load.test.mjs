// SPDX-License-Identifier: 0BSD
// The load of the whole image when the site has faults. On 2026-12-23 one part
// of the public image gave HTTP 500 for 18 minutes, and the load stopped there
// for good in each first visit.
//
//	node --test mem/test/load.test.mjs
import "./sdk.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { CHUNK } from "../src/chunkstore.ts";
import { CachedImage } from "../src/image.ts";
import { fetchRest } from "../src/prefetch.ts";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const N = 60, SIZE = N * CHUNK - 77, data = new Uint8Array(SIZE).map((_, i) => (i * 31 + (i >> 9) + 7 * Math.floor(i / CHUNK)) & 255), PIECE = 4 * CHUNK;
const hashes = Buffer.concat(Array.from({ length: N }, (_, c) => createHash("sha256").update(data.subarray(c * CHUNK, (c + 1) * CHUNK)).digest().subarray(0, 16)));

test("each chunk of the test image has bytes of its own", () => {
	assert.equal(new Set(Array.from({ length: N }, (_, c) => hashes.subarray(c * 16, (c + 1) * 16).toString("hex"))).size, N);
});

/** Only what the image needs of the codec. */
function codec() {
	const raw = new Uint8Array(CHUNK), hash = (b, seed = 0n) => createHash("sha256").update(String(seed)).update(b).digest().readBigUInt64LE();
	return { raw, hash, hashRaw: (n, seed) => hash(raw.subarray(0, n), seed) };
}
function directory() {
	const files = new Map(), held = new Set(), d = { files, full: "", async open(name) {
		// One worker writes, and the others read.
		if (name === "owner" && held.has(name)) throw Object.assign(new Error(name), { name: "DiskInUseError" });
		held.add(name);
		if (!files.has(name)) files.set(name, new Uint8Array(0));
		const resize = (n) => { const b = new Uint8Array(n); b.set(files.get(name).subarray(0, n)); files.set(name, b); };
		return {
			getSize: () => files.get(name).length,
			read(b, { at }) { const p = files.get(name).subarray(at, at + b.length); b.set(p); return p.length; },
			write(b, { at }) { if (files.get(name).length < at + b.length) resize(at + b.length); files.get(name).set(b, at); return b.length; },
			truncate: resize, flush() { if (d.full === name) throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); }, close() { held.delete(name); },
		};
	} };
	return d;
}
const body = (b) => new ReadableStream({ start(c) { c.enqueue(b); c.close(); } });

/** A site whose piece `bad` has a fault. */
function site(fault) {
	const s = { bad: 5, asked: [], fault, piece: PIECE, async read(from, to) {
		const i = from / PIECE;
		s.asked.push(i);
		const b = data.slice(from, to);
		if (i !== s.bad) return body(b);
		if (s.fault === "wrong bytes") b[CHUNK + 3] ^= 1;
		else if (s.fault === "a cut body") return body(b.slice(0, 1000));
		else throw Object.assign(new Error("HTTP 500"), { code: "content-missing" });
		return body(b);
	} };
	return s;
}
const open = (dir, source, more = {}) => CachedImage.open({ dir, codec: codec(), id: { sha256: "an image", size: SIZE }, hashes, source, ...more });
const live = () => new AbortController().signal;

for (const fault of ["HTTP 500", "a cut body", "wrong bytes"]) test(`one part with ${fault} never stops the others, and the load comes back to it`, async () => {
	const s = site(fault), im = await open(directory(), s), rest = fetchRest(im, () => true, live(), () => false);
	for (let i = 0; i < 200 && im.store.count < N - 4; i++) await delay(10);
	assert.ok(im.store.count >= N - 4, `${im.store.count} of ${N} chunks are here`);
	assert.equal(im.store.complete, false);
	assert.ok(im.stats().failed > 0, "the page can say what is missing");
	const tries = () => s.asked.filter((i) => i === 5).length, before = tries();
	assert.ok(before <= 3, `the site is not asked all the time: ${before}`);
	s.bad = -1;
	im.retry();
	assert.equal(await Promise.race([rest, delay(4000).then(() => "not finished")]), true);
	assert.equal(im.stats().failed, 0);
	im.close();
});

test("the next visit loads what the first one did not get", async () => {
	const dir = directory(), s = site("HTTP 500"), one = await open(dir, s), stop = new AbortController(), rest = fetchRest(one, () => true, stop.signal, () => false);
	for (let i = 0; i < 200 && one.store.count < N - 4; i++) await delay(10);
	stop.abort();
	assert.equal(await rest, false);
	one.close();
	s.bad = -1;
	s.asked = [];
	const two = await open(dir, s);
	assert.equal(await fetchRest(two, () => true, live(), () => false), true);
	assert.deepEqual([...new Set(s.asked)], [5], "only the missing part");
	const out = new Uint8Array(SIZE);
	await two.read(0, [out]);
	assert.ok(Buffer.from(out).equals(Buffer.from(data)));
	two.close();
});

test("a guest that works all the time does not stop the load", async () => {
	const s = site(""), im = await open(directory(), s);
	s.bad = -1;
	assert.equal(await Promise.race([fetchRest(im, () => false, live(), () => false, 20), delay(9000).then(() => "not finished")]), true);
	im.close();
});

test("a guest that waits for the bad part does not stop the load of the others", async () => {
	const s = site("HTTP 500"), im = await open(directory(), s), out = new Uint8Array(4096), read = im.read(5 * PIECE, [out]);
	void fetchRest(im, () => true, live(), () => false);
	for (let i = 0; i < 400 && im.store.count < N - 4; i++) await delay(10);
	assert.ok(im.store.count >= N - 4, `${im.store.count}`);
	assert.equal(im.waiting, 1);
	assert.ok(im.stuckMs > 1000, `what the load brings is not for the guest: ${im.stuckMs}`);
	s.bad = -1;
	im.retry();
	await read;
	assert.ok(Buffer.from(out).equals(Buffer.from(data.subarray(5 * PIECE, 5 * PIECE + 4096))));
	im.close();
});

test("the end of the image ends the load at once, also in a pause", async () => {
	const s = site("HTTP 500"), im = await open(directory(), s), rest = fetchRest(im, () => true, live(), () => false);
	for (let i = 0; i < 200 && im.store.count < N - 4; i++) await delay(10);
	await delay(50);
	const t0 = performance.now(), n = s.asked.length;
	im.close();
	await rest;
	assert.ok(performance.now() - t0 < 100);
	await delay(100);
	assert.equal(s.asked.length, n);
});

/** An image with one place in RAM and a drive that takes nothing. */
function ramOnly(source, waitMs) {
	const store = { id: { size: 3 * CHUNK }, chunks: 3, trusted: true, writes: false, ready: () => false, has: () => false, load: () => false, refresh: () => false, retry() {}, store: () => false, flush: () => true, close() {} };
	return new CachedImage({ source, codec: codec(), ramBytes: CHUNK, waitMs }, store);
}

test("a read over two chunks ends with one place in RAM and a full drive", async () => {
	const bytes = new Uint8Array(3 * CHUNK).fill(11, 0, CHUNK).fill(22, CHUNK, 2 * CHUNK), im = ramOnly({ piece: bytes.length, read: async () => body(bytes) }, 1000), out = new Uint8Array(2);
	const got = await Promise.race([Promise.resolve(im.read(CHUNK - 1, [out])).then(() => "read"), delay(3000).then(() => "not finished")]);
	im.close();
	assert.equal(got, "read");
	assert.deepEqual([...out], [11, 22]);
});

test("a server that sends some bytes and ends, again and again, is asked with growing pauses", async () => {
	const at = [], im = ramOnly({ async read() { at.push(performance.now()); return body(Uint8Array.of(1)); } }, 10), read = Promise.resolve(im.read(0, [new Uint8Array(1)]));
	read.catch(() => {});
	await delay(3500);
	im.close();
	await assert.rejects(read, (e) => e.code === "state");
	assert.ok(at.length <= 4, `${at.length} tries in 3.5 s`);
	assert.ok(at[2] - at[1] > 1.5 * (at[1] - at[0]) - 50, at.join());
});

test("a request that ran out of time leaves no listener", async () => {
	const original = AbortSignal.any;
	let lifetime;
	AbortSignal.any = function (signals) { lifetime = signals[0]; return original.call(this, signals); };
	const im = ramOnly({ read: () => new Promise(() => {}) }, 5);
	try {
		await im.fetchRange(0, 1);
		assert.equal(getEventListeners(lifetime, "abort").length, 0);
	} finally {
		AbortSignal.any = original;
		im.close();
	}
});

test("a piece that hangs does not hold up the pieces after it", async () => {
	const s = site(""), read = s.read.bind(s);
	s.bad = -1;
	let go;
	s.read = async (from, to) => from === 0 && !go ? new Promise((r) => (go = () => r(read(from, to)))) : read(from, to);
	const im = await open(directory(), s), rest = fetchRest(im, () => true, live(), () => false);
	for (let i = 0; i < 600 && im.store.count < N - 4; i++) await delay(10);
	assert.equal(im.store.count, N - 4);
	go();
	assert.equal(await Promise.race([rest, delay(5000).then(() => "not finished")]), true);
	im.close();
});

test("a drive that is full at the last step is asked again, and only then the image is complete", async () => {
	const d = directory(), s = site(""), im = await open(d, s);
	s.bad = -1;
	d.full = "chunks";
	const rest = fetchRest(im, () => true, live(), () => false);
	for (let i = 0; i < 400 && im.store.count < N; i++) await delay(10);
	await delay(300);
	assert.equal(im.store.complete, false);
	const asked = s.asked.length;
	d.full = "";
	im.retry();
	assert.equal(await Promise.race([rest, delay(3000).then(() => "not finished")]), true);
	assert.equal(im.store.complete, true);
	assert.equal(s.asked.length, asked, "nothing is loaded again");
	im.close();
});

test("a guest read repairs a short disk slot after the RAM cache was released", async () => {
	const d = directory(), s = site("");
	const im = await open(d, s, { id: { sha256: "one piece", size: PIECE }, hashes: hashes.subarray(0, 4 * 16) });
	s.bad = -1;
	try {
		await im.fetchRange(0, 4);
		assert.equal(im.store.ready(3), true);
		assert.equal(im.ram.shrink(), true);
		const at = 4 * CHUNK - 32;
		d.files.set("chunks", d.files.get("chunks").slice(0, at + 16));
		const out = new Uint8Array(32);
		await im.read(at, [out]);
		assert.deepEqual(out, data.slice(at, at + out.length));
		assert.deepEqual(s.asked, [0, 0]);
		assert.equal(im.store.ready(3), true);
	} finally { im.close(); }
});

test("a complete image is not read again at each visit", async () => {
	const d = directory(), s = site(""), one = await open(d, s);
	s.bad = -1;
	await fetchRest(one, () => true, live(), () => false);
	one.close();
	const two = await open(d, s);
	assert.equal(await fetchRest(two, () => true, live(), () => false), true);
	assert.equal(two.stats().diskBytes, 0);
	assert.ok(!two.store.ready(0), "nobody read it");
	two.close();
	// The last bytes did not reach the drive before the power went off.
	d.files.set("chunks", d.files.get("chunks").slice(0, -1));
	const three = await open(d, s);
	assert.equal(three.store.complete, false);
	assert.equal(await fetchRest(three, () => true, live(), () => false), true);
	const out = new Uint8Array(SIZE);
	await three.read(0, [out]);
	assert.ok(Buffer.from(out).equals(Buffer.from(data)));
	three.close();
});

test("a machine that only reads the store finds what the other one brings", async () => {
	const d = directory(), good = site(""), none = site("");
	good.bad = -1;
	none.read = async () => { throw Object.assign(new Error("no internet"), { code: "content-offline" }); };
	const writer = await open(d, good), reader = await open(d, none), out = new Uint8Array(4096), read = reader.read(3 * CHUNK + 5, [out]), rest = fetchRest(reader, () => true, live(), () => false);
	assert.equal(reader.store.writes, false);
	await delay(100);
	assert.equal(reader.waiting, 1);
	await writer.fetchRange(0, 8);
	reader.retry();
	assert.equal(await Promise.race([read.then(() => "read"), delay(2000).then(() => "not finished")]), "read");
	assert.ok(Buffer.from(out).equals(Buffer.from(data.subarray(3 * CHUNK + 5, 3 * CHUNK + 5 + 4096))));
	await fetchRest(writer, () => true, live(), () => false);
	reader.retry();
	assert.equal(await Promise.race([rest, delay(4000).then(() => "not finished")]), true);
	assert.equal(reader.store.complete, true);
	writer.close();
	reader.close();
});

test("a reader uses the writer's chunk while its own network request is still silent", async () => {
	const d = directory(), good = site(""), entered = Promise.withResolvers();
	good.bad = -1;
	const writer = await open(d, good), reader = await open(d, {
		async read(_from, _to, { signal }) {
			entered.resolve();
			return new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
		},
	}, { waitMs: 30_000 });
	const out = new Uint8Array(32).fill(91), read = Promise.resolve(reader.read(CHUNK + 11, [out]));
	try {
		await entered.promise;
		await writer.fetchRange(0, 4);
		assert.equal(await Promise.race([read.then(() => "read"), delay(2500).then(() => "still waiting")]), "read");
		assert.deepEqual(out, data.slice(CHUNK + 11, CHUNK + 43));
		assert.equal(reader.waiting, 0);
	} finally {
		reader.close();
		writer.close();
		await read.catch(() => {});
	}
});

test("after close() nothing is read, also when a hash is on its way", async () => {
	const s = site(""), im = await open(directory(), s), digest = crypto.subtle.digest.bind(crypto.subtle);
	s.bad = -1;
	const entered = Promise.withResolvers(), gate = Promise.withResolvers();
	crypto.subtle.digest = async (...a) => (entered.resolve(), await gate.promise, digest(...a));
	try {
		const out = new Uint8Array(64).fill(0xee), read = im.read(0, [out]);
		await entered.promise;
		im.close();
		await assert.rejects(Promise.race([read, delay(500)]), { code: "state" });
		gate.resolve();
		await delay(50);
		assert.ok(out.every((b) => b === 0xee));
		assert.equal(im.store.count, 0);
		await assert.rejects(im.read(0, [out]), { code: "state" });
	} finally {
		crypto.subtle.digest = digest;
	}
});

test("an empty guest read inside a missing chunk needs no image bytes", async () => {
	const s = site(""), im = await open(directory(), s);
	try {
		await im.read(1, [new Uint8Array(0)]);
		await im.read(SIZE, []);
		assert.deepEqual(s.asked, []);
		assert.equal(im.ram.bytes, 0);
		assert.equal(im.waiting, 0);
	} finally { im.close(); }
});

test("a guest read with a non-integer offset leaves the output alone", async () => {
	const s = site(""), im = await open(directory(), s), out = Uint8Array.of(91);
	try {
		for (const off of [NaN, 0.5]) {
			await assert.rejects(async () => im.read(off, [out]), { code: "state" });
			assert.equal(out[0], 91);
		}
		assert.deepEqual(s.asked, []);
	} finally { im.close(); }
});

test("stats keep the last guest miss after recovery and a background download", async () => {
	const s = site(""), im = await open(directory(), s);
	s.bad = -1;
	try {
		await im.read(0, [new Uint8Array(1)]);
		const last = im.lastMiss;
		assert.ok(last > 0);
		await im.fetchRange(8, 12, "low");
		assert.equal(im.stuckMs, 0);
		assert.equal(im.stats().lastMiss, last);
	} finally { im.close(); }
});

test("a read outside the image is refused at once", async () => {
	const s = site(""), im = await open(directory(), s), out = new Uint8Array(2).fill(9);
	for (const at of [SIZE - 1, N * CHUNK, -1]) await assert.rejects(im.read(at, [out]), { code: "state" }, `${at}`);
	assert.deepEqual([...out], [9, 9]);
	assert.equal(s.asked.length, 0);
	im.close();
});

test("closing the image releases a guest waiting for a stored chunk to be checked", async () => {
	const d = directory(), s = site("");
	s.bad = -1;
	const first = await open(d, s, { hashes: null });
	await first.fetchRange(0, 1);
	first.close();

	const im = await open(d, s), digest = crypto.subtle.digest;
	const entered = Promise.withResolvers(), finish = Promise.withResolvers();
	crypto.subtle.digest = async (...args) => {
		entered.resolve();
		await finish.promise;
		return digest.apply(crypto.subtle, args);
	};
	const out = new Uint8Array(8).fill(91);
	const read = Promise.resolve(im.read(0, [out]));
	try {
		await entered.promise;
		im.close();
		await assert.rejects(Promise.race([read, delay(500)]), { code: "state" });
		assert.equal(im.waiting, 0);
	} finally {
		finish.resolve();
		await read.catch(() => {});
		crypto.subtle.digest = digest;
		im.close();
	}
	assert.deepEqual([...out], Array(8).fill(91));
	assert.equal(im.store.ready(0), false);
});

test("closing during a Save-Data check ends the background load normally", async t => {
	const d = directory(), s = site("");
	s.bad = -1;
	const first = await open(d, s, { hashes: null });
	await first.fetchRange(0, 1);
	first.close();

	const im = await open(d, s), entered = Promise.withResolvers(), resume = Promise.withResolvers();
	const digest = crypto.subtle.digest.bind(crypto.subtle);
	t.mock.method(crypto.subtle, "digest", async (...args) => {
		entered.resolve();
		await resume.promise;
		return digest(...args);
	});
	const rest = fetchRest(im, () => true, live(), () => true, 0);
	try {
		await entered.promise;
		im.close();
		assert.equal(await rest, false);
	} finally {
		resume.resolve();
		im.close();
	}
});

test("a completed background load leaves no retry or request timers pending", async () => {
	const s = site(""), im = await open(directory(), s);
	s.bad = -1;
	const pause = im.pause.bind(im);
	let pending = 0;
	im.pause = (...args) => {
		pending++;
		return pause(...args).finally(() => { pending--; });
	};
	try {
		assert.equal(await fetchRest(im, () => true, live(), () => false, 0), true);
		await delay(0);
		assert.equal(pending, 0);
	} finally { im.close(); }
});

test("a silent request releases idle cache slots and can use RAM again when bytes arrive", async () => {
	const entered = Promise.withResolvers(), send = Promise.withResolvers();
	const s = site(""), read = s.read.bind(s);
	s.bad = -1;
	s.read = async (from, to) => {
		if (from === PIECE) {
			entered.resolve();
			await send.promise;
		}
		return read(from, to);
	};
	const im = await open(directory(), s, { idleMs: 25 });
	let loading;
	try {
		await im.fetchRange(0, 4);
		assert.ok(im.ram.bytes > 0);
		loading = im.fetchRange(4, 8);
		await entered.promise;
		for (let i = 0; i < 50 && im.ram.bytes; i++) await delay(10);
		assert.equal(im.ram.bytes, 0);
		send.resolve();
		await loading;
		const out = new Uint8Array(19);
		await im.read(PIECE + 33, [out]);
		assert.deepEqual(out, data.slice(PIECE + 33, PIECE + 52));
		for (let i = 0; i < 50 && im.ram.bytes; i++) await delay(10);
		assert.equal(im.ram.bytes, 0);
	} finally {
		send.resolve();
		im.close();
		await loading;
	}
});

test("a background load gives its RAM back even before the first guest read", async () => {
	const s = site(""), im = await open(directory(), s, { idleMs: 20 });
	s.bad = -1;
	try {
		await im.fetchRange(0, 4, "low");
		for (let i = 0; i < 100 && im.ram.bytes; i++) await delay(10);
		assert.equal(im.ram.bytes, 0);
		const out = new Uint8Array(64);
		await im.read(CHUNK + 5, [out]);
		assert.deepEqual(out, data.slice(CHUNK + 5, CHUNK + 69));
		assert.deepEqual(s.asked, [0]);
	} finally {
		im.close();
	}
});

test("a reader waits for the writer to make all chunks durable", async () => {
	const d = directory(), s = site("");
	s.bad = -1;
	const writer = await open(d, s), reader = await open(d, s);
	const stop = new AbortController();
	let rest;
	try {
		d.full = "chunks";
		await writer.fetchRange(0, N);
		assert.equal(writer.store.count, N);
		assert.equal(writer.store.complete, false);
		rest = fetchRest(reader, () => true, stop.signal, () => false, 0);
		for (let i = 0; i < 200 && !reader.store.ready(N - 1); i++) await delay(10);
		assert.equal(reader.store.ready(N - 1), true);
		assert.equal(reader.store.complete, false);
		d.full = "";
		assert.equal(writer.store.flush(), true);
		reader.retry();
		assert.equal(await Promise.race([rest, delay(3000)]), true);
	} finally {
		stop.abort();
		reader.close();
		writer.close();
		await rest;
	}
});

test("a source with limits of its own is not cut by the image", async () => {
	const s = site(""), read = s.read.bind(s);
	s.bad = -1;
	s.ends = true;
	s.read = async (from, to) => (await delay(200), read(from, to));
	const im = await open(directory(), s, { waitMs: 50 }), out = new Uint8Array(64);
	await im.read(0, [out]);
	assert.equal(s.asked.length, 1);
	im.close();
});
