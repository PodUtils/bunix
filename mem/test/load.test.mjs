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
const N = 60, SIZE = N * CHUNK - 77, data = new Uint8Array(SIZE).map((_, i) => (i * 31 + (i >> 9)) & 255), PIECE = 4 * CHUNK;
const hashes = Buffer.concat(Array.from({ length: N }, (_, c) => createHash("sha256").update(data.subarray(c * CHUNK, (c + 1) * CHUNK)).digest().subarray(0, 16)));

/** Only what the image needs of the codec. */
function codec() {
	const raw = new Uint8Array(CHUNK), hash = (b, seed = 0n) => createHash("sha256").update(String(seed)).update(b).digest().readBigUInt64LE();
	return { raw, hash, hashRaw: (n, seed) => hash(raw.subarray(0, n), seed) };
}
function directory() {
	const files = new Map();
	return { files, async open(name) {
		if (!files.has(name)) files.set(name, new Uint8Array(0));
		const resize = (n) => { const b = new Uint8Array(n); b.set(files.get(name).subarray(0, n)); files.set(name, b); };
		return {
			getSize: () => files.get(name).length,
			read(b, { at }) { const p = files.get(name).subarray(at, at + b.length); b.set(p); return p.length; },
			write(b, { at }) { if (files.get(name).length < at + b.length) resize(at + b.length); files.get(name).set(b, at); return b.length; },
			truncate: resize, flush() {}, close() {},
		};
	} };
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
	const store = { id: { size: 3 * CHUNK }, chunks: 3, trusted: true, writes: false, ready: () => false, has: () => false, load: () => false, store: () => false, flush() {}, close() {} };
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
