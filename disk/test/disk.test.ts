// SPDX-License-Identifier: 0BSD
// First checks of SegDisk on the model: data comes back, now and after a
// new open.
//
//   node --test disk/test/disk.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { SegDisk } from "../src/disk.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, MiB = K * K, B = 4096;

test("random writes, discards and reads agree with a flat array", async () => {
	const r = random(3), size = 8 * MiB, flat = new Uint8Array(size), dir = new ModelDir();
	let d = await SegDisk.open(dir.mount(), { batch: 8, create: true });
	assert.equal(d.complete, false);
	await d.format({ size, segment: 256 * K });
	for (let i = 0; i < 3000; i++) {
		const n = (1 + Math.floor(r() * r() * 40)) * B, off = Math.floor(r() * (size - n) / B) * B, k = r();
		if (k < 0.45) {
			const v = new Uint8Array(n);
			for (let j = 0; j < n; j += 1 + (i % 64)) v[j] = r() * 256;
			if (r() < 0.2) v.fill(0, 0, n / 2);
			flat.set(v, off);
			const cut = Math.floor(r() * n);
			await d.write(off, [v.subarray(0, cut), v.subarray(cut)]);
		} else if (k < 0.55) {
			flat.fill(0, off, off + n);
			await d.discard(off, n);
		} else if (k < 0.6) {
			const o = off + Math.floor(r() * 5000), m = Math.min(size - o, 1 + Math.floor(r() * 9000));
			const v = new Uint8Array(m).fill(i);
			flat.set(v, o);
			await d.write(o, [v]);
		} else if (k < 0.62) await d.flush();
		else if (k < 0.64) await d.maintain(r() < 0.8);
		else if (k < 0.645) {
			if (r() < 0.5) await d.stop();
			else {
				d.close();
				dir.kill();
			}
			d = await SegDisk.open(dir.mount(), { batch: 8 });
			assert.equal(d.complete, true);
		} else {
			const o = off + (r() < 0.2 ? Math.floor(r() * 4000) : 0), m = Math.min(n, size - o), a = new Uint8Array(m);
			await d.read(o, [a.subarray(0, m >> 2), a.subarray(m >> 2)]);
			assert.ok(Buffer.compare(a, flat.subarray(o, o + m)) === 0, `step ${i}: read ${o}+${m}`);
		}
	}
	const all = new Uint8Array(size);
	await d.read(0, [all]);
	assert.ok(Buffer.compare(all, flat) === 0);
	console.log(d.info());
	await d.stop();
});

/** A guest with small blocks sends parts of one 4 KiB block at the same time. */
test("changes of the same block at the same time are all there, in their order", async () => {
	const size = 64 * B, part = (at: number, n: number, v: number) => ({ at, data: new Uint8Array(n).fill(v) });
	for (let seed = 1; seed <= 150; seed++) {
		const r = random(seed), dir = new ModelDir({ later: seed % 2 === 0 }), d = await SegDisk.open(dir.mount(), { batch: 4, maxOpen: 4, create: true }), flat = new Uint8Array(size).fill(1);
		await d.format({ size, segment: 128 * K });
		await d.write(0, [flat]);
		for (let round = 0; round < 6; round++) {
			const all: (void | Promise<void>)[] = [], hot = Math.floor(r() * 60) * B;
			for (let i = 0; i < 12; i++) {
				const at = hot + Math.floor(r() * 24) * 512, n = (1 + Math.floor(r() * 12)) * 512, k = r();
				if (k < 0.6) {
					const w = part(at, Math.min(n, size - at), 2 + (seed + round * 12 + i) % 250);
					flat.set(w.data, w.at);
					all.push(d.write(w.at, [w.data]));
				} else if (k < 0.75) {
					const from = Math.ceil(at / B) * B, to = Math.max(from, Math.floor((at + n) / B) * B);
					flat.fill(0, from, to);
					all.push(d.discard(at, n));
				} else if (k < 0.9) {
					flat.fill(0, at, Math.min(size, at + n));
					all.push(d.writeZeroes(at, Math.min(n, size - at)));
				} else {
					const w = part(Math.floor(at / B) * B, B, 2 + (seed * 7 + i) % 250);
					flat.set(w.data, w.at);
					all.push(d.write(w.at, [w.data]));
				}
				if (r() < 0.2) await new Promise((f) => setImmediate(f));
			}
			await Promise.all(all);
			const got = new Uint8Array(size);
			await d.read(0, [got]);
			const wrong = got.findIndex((x, i) => x !== flat[i]);
			assert.equal(wrong, -1, `seed ${seed}, round ${round}: byte ${wrong} is ${got[wrong]}, not ${flat[wrong]}`);
		}
		await d.flush();
		dir.kill();
		const again = await SegDisk.open(dir.mount(), { batch: 4 }), got = new Uint8Array(size);
		await again.read(0, [got]);
		assert.ok(!Buffer.compare(got, flat), `seed ${seed}: after a restart`);
	}
});

test("a request that is not on the disk is an error, and changes nothing", async () => {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { create: true, batch: 4, waitMs: 0 }), size = 16 * B, b = new Uint8Array(B).fill(1);
	await d.format({ size, segment: 256 * 1024 });
	await d.write(size - B, [b]);
	for (const [off, len] of [[size, B], [size - B, 2 * B], [-B, B], [2 ** 53, B], [NaN, B]] as const) {
		const v = [new Uint8Array(len)];
		for (const f of [() => d.write(off, v), () => d.read(off, v), () => d.discard(off, len), () => d.writeZeroes(off, len)]) await assert.rejects(async () => f(), RangeError, `${off} ${len}`);
	}
	await d.flush();
	dir.kill();
	const again = await SegDisk.open(dir.mount(), { waitMs: 0 }), got = new Uint8Array(B);
	await again.read(size - B, [got]);
	assert.deepEqual(got, b);
});
