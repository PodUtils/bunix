// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { readCkptHead, verifyCkpt } from "../src/ckpt.ts";
import { SegDisk } from "../src/disk.ts";
import { CLUSTER, segName } from "../src/format.ts";
import { fix } from "../src/moment.ts";
import { RetainedMap } from "../src/retained.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";

import { retain } from "../src/points.ts";
import { random } from "./random.ts";

const opts = { waitMs: 0, batch: 4 };

test("a retained map survives collection and restart and stays out of exports", async () => {
	const dir = new ModelDir();
	let d = await SegDisk.open(dir.mount(), { ...opts, create: true });
	try {
		await d.format({ size: 512 * BLOCK, segment: 2 * CLUSTER });
		const maps = new Map<number, RetainedMap>();
		for (const n of [1, 2]) {
			if (n === 2) await d.write(0, [dataOf(1, 0, 512)]);
			const { gen } = d.seal();
			const map = RetainedMap.copy(d.store.map);
			maps.set(gen, map);
			d.store.retained.set(gen, map);
			await d.keeper.checkpoint();
			d.keeper.secure();
		}
		const old = Array.from(maps.values())[1]!;
		assert.ok(old.segments.size > 2);
		await d.discard(0, d.size);
		await d.write(0, [dataOf(2, 0, 1)]);
		await d.flush();
		dir.powerCut(() => 0);
		d.close();
		d = await SegDisk.open(dir.mount(), opts);
		for (let i = 0; i < 3; i++) await d.maintain(true);
		const live = await fix(d);
		try {
			assert.deepEqual(d.store.retained, maps);
			assert.deepEqual(Array.from(live.parts(), p => p.c), [0]);
			for (const { c, parts } of old.parts()) {
				const out = new Uint8Array(CLUSTER);
				assert.equal(await live.read(c, parts, out), 65535);
				assert.deepEqual(out, dataOf(1, c * 16, 16));
			}
		} finally { live.end(); }
		const first = Array.from(old.segments)[0]!;
		assert.ok(dir.files.get(segName(first))!.size);
		d.store.retained.clear();
		await d.maintain(true);
		assert.equal(dir.files.get(segName(first))!.size, 0);
	} finally { d.close(); }
});

test("a failed map check leaves the previous checkpoint as the next fallback", async () => {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...opts, create: true });
	try {
		await d.format({ size: 32 * BLOCK, segment: 2 * CLUSTER });
		await d.write(0, [dataOf(1, 0, 1)]);
		d.seal();
		await retain(d);
		const k = d.keeper, previous = k.ckpt.slot;
		const file = k.files.ckpts[1 - previous]!, write = file.write.bind(file);
		file.write = (buf, o) => {
			const bytes = buf.slice();
			if (o.at === 4096) bytes[16]! ^= 1;
			return write(bytes, o);
		};
		await d.write(0, [dataOf(2, 0, 1)]);
		d.seal();
		await assert.rejects(retain(d), /saved disk maps/);
		assert.equal(k.ckpt.slot, previous);
	} finally { d.close(); }
});

test("a cut at each disk map operation retains the last point and the confirmed write", async t => {
	async function trial(cut: number, seed: number) {
		const dir = new ModelDir();
		let d = await SegDisk.open(dir.mount(), { ...opts, create: true });
		try {
			await d.format({ size: 32 * BLOCK, segment: 2 * CLUSTER });
			await d.write(0, [dataOf(1, 0, 1)]);
			const { gen } = d.seal();
			await retain(d);
			const old = d.store.retained.get(gen)!;
			await d.write(0, [dataOf(2, 0, 1)]);
			await d.flush();
			d.seal();
			const before = dir.calls;
			if (cut) dir.cutAt = before + cut;
			if (cut) await assert.rejects(retain(d), PowerCut);
			else await retain(d);
			const count = dir.calls - before;
			dir.powerCut(random(seed));
			d.close();
			d = await SegDisk.open(dir.mount(), opts);
			assert.deepEqual(d.store.retained.get(gen), old);
			const bytes = new Uint8Array(BLOCK);
			await d.read(0, [bytes]);
			assert.deepEqual(bytes, dataOf(2, 0, 1));
			return count;
		} finally { d.close(); }
	}
	const n = await trial(0, 502);
	for (let cut = 1; cut <= n; cut++) for (let seed = 1; seed <= 4; seed++) await trial(cut, seed);
	t.diagnostic(`${n} operations, ${4 * n} power cuts`);
});

test("readback checks the writer without changing its maps", async t => {
	const d = await SegDisk.open(new ModelDir().mount(), { ...opts, create: true });
	t.after(() => d.close());
	await d.format({ size: 64 * BLOCK, segment: 2 * CLUSTER });
	await retain(d); // An empty map precedes the other maps.
	await d.write(0, [dataOf(1, 0, 1)]);
	await d.write(3 * BLOCK, [dataOf(2, 3, 1)]);
	const { gen } = d.seal();
	await retain(d);
	const s = d.store;
	await d.keeper.urgent(() => {
		const k = d.keeper;
		k.checkpointNow(true);
		const { id, slot } = k.ckpt, file = k.files.ckpts[slot]!;
		const h = readCkptHead(s.c, s.io, file, s.seed, s.super.uid)!;
		const verify = () => verifyCkpt(s, file, h, id);
		assert.equal(verify(), true);
		assert.equal(verifyCkpt(s, file, h, id + 1), false);
		for (const a of [s.segs.used, s.retained.get(gen)!.words]) {
			const before = a[0]!;
			a[0] = before ^ 1;
			assert.equal(verify(), false);
			assert.equal(a[0], before ^ 1);
			a[0] = before;
			assert.equal(verify(), true);
		}
		const lookup = s.map.lookup.bind(s.map);
		s.map.lookup = (c, out) => {
			const n = lookup(c, out);
			out[0]!.loc ^= 1;
			return n;
		};
		assert.equal(verify(), false);
		s.map.lookup = lookup;
		assert.equal(verify(), true);
	});
});

for (const cut of ["kill", "power"]) test(cut + " ignores a rejected map even when its checksums are correct", async t => {
	const dir = new ModelDir();
	const d = await SegDisk.open(dir.mount(), { ...opts, create: true });
	t.after(() => d.close());
	await d.format({ size: 32 * BLOCK });
	await d.write(0, [dataOf(1, 0, 1)]);
	const first = d.seal();
	await retain(d);
	const old = d.store.retained.get(first.gen)!.parts().next().value!.parts[0]!;
	await d.write(0, [dataOf(2, 0, 1)]);
	await d.flush();
	d.seal();
	await retain(d);
	const { map } = d.store, lookup = map.lookup.bind(map);
	// Write a real older record to the new map. Restore the lookup before readback.
	map.lookup = (c, out) => {
		const n = lookup(c, out);
		Object.assign(out[0]!, old);
		map.lookup = lookup;
		return n;
	};
	await assert.rejects(retain(d), /saved disk maps/);
	if (cut === "kill") dir.kill();
	else dir.powerCut(random(613));
	d.close();
	const next = await SegDisk.open(dir.mount(), opts);
	t.after(() => next.close());
	const buf = new Uint8Array(BLOCK);
	await next.read(0, [buf]);
	const expected = dataOf(2, 0, 1);
	assert.ok(buf.every((v, i) => v === expected[i]), "restart opened the rejected map");
});
