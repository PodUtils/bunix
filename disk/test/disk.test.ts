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
