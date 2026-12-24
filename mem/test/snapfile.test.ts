// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Codec, PAGE } from "../src/codec.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { codecWasm, Crash, MemDir, rng } from "./util.ts";

const wasm = codecWasm();
const PAGES = 700;

/** A memory with zero, equal and random pages, and a map of free pages with junk in them. */
function machine(rand: () => number) {
	const mem = new Uint8Array(PAGES * PAGE), free = new Uint8Array(Math.ceil(PAGES / 8)), want = new Uint8Array(PAGES * PAGE);
	for (let p = 0; p < PAGES; p++) {
		const page = mem.subarray(p * PAGE, (p + 1) * PAGE), kind = rand();
		if (kind < 0.3) continue;
		if (kind < 0.5) page.fill(1 + rand() * 255);
		else for (let i = 0; i < PAGE; i += 1 + Math.floor(rand() * 9)) page[i] = rand() * 256;
		if (rand() < 0.3) free[p >> 3]! |= 1 << (p & 7);
		else want.set(page, p * PAGE);
	}
	return { mem, free, want };
}

const open = (d: MemDir) => SnapFile.open(d, new Codec(wasm));
/** The bytes of the file with the newest snapshot. */
const bytes = (d: MemDir) => FILES.map((n) => d.bytes(n)).sort((x, y) => y.length - x.length)[0]!;

test("a loaded memory is the saved one, without the free pages", async () => {
	for (let seed = 0; seed < 8; seed++) {
		const r = rng(seed), d = new MemDir(r), { mem, free, want } = machine(r);
		const a = await open(d);
		const s = await a.save(mem, free, { hello: seed });
		await a.verify();
		assert.equal(s.pages + s.freePages + s.zeroPages, PAGES);
		a.close();
		const b = await open(d);
		assert.deepEqual(b.meta(), { hello: seed });
		// The new memory has data below usedEnd, as a fresh kernel has.
		const usedEnd = Math.floor(r() * PAGES * PAGE), dst = new Uint8Array(PAGES * PAGE).fill(0xaa, 0, usedEnd);
		await b.load(dst, usedEnd);
		const end = Math.ceil(usedEnd / PAGE) * PAGE;
		assert.equal(Buffer.compare(dst.subarray(0, end), want.subarray(0, end)), 0);
		assert.equal(Buffer.compare(dst, want), 0);
	}
});

test("one changed byte anywhere is found", async () => {
	const r = rng(5), d = new MemDir(r), { mem, free } = machine(r);
	const a = await open(d);
	const s = await a.save(mem, free, { x: 1 });
	a.close();
	const file = bytes(d), used = file.slice(0, s.size);
	assert.equal(used.length, file.length);
	for (let i = 0; i < 400; i++) {
		const at = Math.floor(r() * used.length);
		file.set(used);
		file[at]! ^= 1 << Math.floor(r() * 8);
		const b = await open(d);
		let ok = b.meta() !== null;
		const seen = await b.verify().then(() => true, () => false);
		if (!ok) assert.equal(seen, false);
		if (ok) ok = await b.load(new Uint8Array(PAGES * PAGE), 0).then(() => true, () => false);
		assert.equal(ok, seen, "verify() and load() agree");
		// The slot without a head has one kind of damage that is seen as a save of another form, and the save is good.
		if (ok) assert.ok(at >= 4096 && at < 8192, `byte ${at} changed and nothing saw it`);
		b.close();
	}
});

test("an abort leaves the snapshot before it", async () => {
	// Longer than one batch of frames, so that the save gives way to the abort.
	const r = rng(9), d = new MemDir(r), mem = new Uint8Array(3000 * PAGE).fill(3), a = await open(d);
	await a.save(mem, undefined, 1);
	mem.fill(4);
	const ac = new AbortController(), p = a.save(mem, undefined, 2, { signal: ac.signal });
	ac.abort(new Error("stop"));
	await assert.rejects(p, /stop/);
	for (const f of [a, null]) {
		const x = f ?? (a.close(), await open(d)), dst = new Uint8Array(3000 * PAGE);
		assert.equal(x.meta(), 1);
		await x.load(dst, 0);
		assert.ok(dst.every((v) => v === 3));
	}
});

/** Change a part of a machine: pages get other bytes, become free, zero or used. */
function work(m: ReturnType<typeof machine>, rand: () => number, share: number): ReturnType<typeof machine> {
	const mem = m.mem.slice(), free = m.free.slice(), want = m.want.slice();
	for (let p = 0; p < PAGES; p++) {
		if (rand() > share) continue;
		const page = mem.subarray(p * PAGE, (p + 1) * PAGE), kind = rand();
		free[p >> 3]! &= ~(1 << (p & 7));
		if (kind < 0.2) page.fill(0);
		else page[Math.floor(rand() * PAGE)]! ^= 1 + Math.floor(rand() * 255);
		if (kind > 0.8) free[p >> 3]! |= 1 << (p & 7);
		want.set(kind > 0.8 ? new Uint8Array(PAGE) : page, p * PAGE);
	}
	return { mem, free, want };
}

test("a save of the changes is small, and gives the whole memory back", async () => {
	for (let seed = 0; seed < 6; seed++) {
		const r = rng(50 + seed), d = new MemDir(r);
		let m = machine(r), a = await open(d);
		const all = await a.save(m.mem, m.free, 0);
		for (let n = 1; n < 40; n++) {
			m = work(m, r, n % 7 ? 0.02 : 0.5);
			const s = await a.save(m.mem, m.free, n, { quick: r() < 0.5 });
			if (r() < 0.5) await a.verify();
			if (n === 1) assert.ok(s.bytes < all.bytes / 5 && s.samePages > 300, JSON.stringify([all, s]));
			if (r() < 0.3) {
				// A new worker.
				a.close();
				a = await open(d);
			}
			assert.equal(a.meta(), n);
			const usedEnd = Math.floor(r() * PAGES * PAGE), dst = new Uint8Array(PAGES * PAGE).fill(0xaa, 0, usedEnd);
			await a.load(dst, usedEnd);
			assert.equal(Buffer.compare(dst, m.want), 0, `save ${n}`);
		}
		assert.ok(FILES.reduce((n, f) => n + d.bytes(f).length, 0) < 4 * all.bytes, "old saves give their space back");
		a.close();
	}
});

test("the image cache uses the same buffers during a save and a load", async () => {
	const r = rng(77), d = new MemDir(r), codec = new Codec(wasm), a = await SnapFile.open(d, codec), count = 40_000;
	const mem = new Uint8Array(count * PAGE), free = new Uint8Array(count / 8);
	for (let p = 0; p < count; p += 3) mem.fill(1 + p % 250, p * PAGE, p * PAGE + 100);
	let on = true, turns = 0;
	// It works in each gap that the save leaves.
	const other = () => {
		codec.raw.fill(0xee);
		codec.frame.fill(0xee);
		turns++;
		if (on) setImmediate(other);
	};
	other();
	try {
		await a.save(mem, free, 0);
		for (let n = 1; n < 6; n++) {
			for (let k = 0; k < 30; k++) mem[Math.floor(r() * count) * PAGE + 7]! ^= 0x55;
			await a.save(mem, free, n);
			const dst = new Uint8Array(count * PAGE);
			await a.load(dst, 0);
			assert.equal(Buffer.compare(dst, mem), 0, `save ${n}`);
		}
	} finally {
		on = false;
	}
	assert.ok(turns > 20, `${turns} turns`);
});

test("a crash at any write leaves the save before it, or the new one, and never none", async () => {
	const kept = { old: 0, new: 0 };
	for (let seed = 0; seed < 24; seed++) {
		const r = rng(1000 + seed), old = machine(r), quick = seed % 3 === 2, now = work(old, r, seed % 2 ? 0.05 : 0.9);
		for (let fuse = 0; ; fuse++) {
			const d = new MemDir(r);
			let a = await open(d);
			await a.save(old.mem, old.free, "first");
			// The save before has two parts, or it is in the second file.
			await a.save(old.mem, old.free, "old", { quick: seed % 4 < 2 });
			d.fuse = fuse;
			let done = false;
			try {
				await a.save(now.mem, now.free, "new", { quick });
				done = true;
			} catch (e) {
				assert.ok(e instanceof Crash);
			}
			d.crash(r() < 0.3);
			a = await open(d);
			const meta = a.meta<"old" | "new">()!, dst = new Uint8Array(PAGES * PAGE);
			assert.ok(meta === "new" || !done && meta === "old", `seed ${seed}, call ${fuse}: ${meta}`);
			await a.load(dst, 0);
			assert.equal(Buffer.compare(dst, meta === "new" ? now.want : old.want), 0);
			kept[meta]++;
			a.close();
			if (done) break;
		}
	}
	console.log(`# ${kept.old} times the save before, ${kept.new} times the new one, 0 times none`);
	assert.ok(kept.old > 50 && kept.new > 24);
});

test("repeated quick saves bound the bytes required by a later visit", async () => {
	const rand = rng(21), mem = new Uint8Array(128 * PAGE), d = new MemDir(), s = await open(d);
	for (let i = 0; i < mem.length; i++) mem[i] = rand() * 256;
	try {
		const first = await s.save(mem, undefined, 0);
		let largestDelta = 0, full = 0;
		for (let round = 1; round <= 16; round++) {
			for (let p = 0; p < 16; p++) mem[p * PAGE] = round;
			const next = await s.save(mem, undefined, round, { quick: true });
			if (next.pages === first.pages) full++;
			else largestDelta = Math.max(largestDelta, next.bytes);
			assert.ok(next.size <= 2 * first.size + largestDelta);
		}
		assert.ok(full > 0);
		const back = new Uint8Array(mem.length);
		await s.load(back, 0);
		assert.deepEqual(back, mem);
	} finally { s.close(); }
});

test("a checked close can append past the normal rotation point and still detects damage", async () => {
	for (const damage of [false, true]) {
		const rand = rng(37), d = new MemDir(), s = await open(d);
		const mem = new Uint8Array(128 * PAGE);
		for (let i = 0; i < mem.length; i++) mem[i] = rand() * 256;
		try {
			await s.save(mem, undefined, "first");
			for (let p = 0; p < 80; p++) mem[p * PAGE]! ^= 1;
			const previous = mem.slice();
			await s.save(mem, undefined, "second");
			await s.prove(s.current);
			mem[0]! ^= 1;
			const pos = bytes(d).length;
			const hash = s.codec.hashPage.bind(s.codec);
			let hit = false;
			s.codec.hashPage = page => {
				if (damage && !hit && bytes(d).length > pos) {
					hit = true;
					return hash(page) ^ 1n;
				}
				return hash(page);
			};
			const save = s.save(mem, undefined, "end", { closing: true });
			if (damage) {
				await assert.rejects(save, /damaged/);
				assert.ok(hit);
			} else assert.equal((await save).pages, 1);
			await s.close();
			const reopened = await open(d), back = new Uint8Array(mem.length);
			await reopened.load(back, 0);
			assert.deepEqual(back, damage ? previous : mem);
			await reopened.close();
		} finally { await s.close(); }
	}
});
