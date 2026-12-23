// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Codec, PAGE } from "../src/codec.ts";
import { SnapFile } from "../src/snapfile.ts";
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

const open = async (d: MemDir) => {
	const f = await d.open("snap", true);
	return { file: new SnapFile(f, new Codec(wasm)), raw: f };
};

test("a loaded memory is the saved one, without the free pages", async () => {
	for (let seed = 0; seed < 8; seed++) {
		const r = rng(seed), d = new MemDir(r), { mem, free, want } = machine(r);
		const a = await open(d);
		const s = await a.file.save(mem, free, { hello: seed });
		await a.file.verify();
		assert.equal(s.pages + s.freePages + s.zeroPages, PAGES);
		a.file.close();
		const b = await open(d);
		assert.deepEqual(b.file.meta(), { hello: seed });
		// The new memory has data below usedEnd, as a fresh kernel has.
		const usedEnd = Math.floor(r() * PAGES * PAGE), dst = new Uint8Array(PAGES * PAGE).fill(0xaa, 0, usedEnd);
		await b.file.load(dst, usedEnd);
		const end = Math.ceil(usedEnd / PAGE) * PAGE;
		assert.equal(Buffer.compare(dst.subarray(0, end), want.subarray(0, end)), 0);
		assert.equal(Buffer.compare(dst, want), 0);
	}
});

test("one changed byte anywhere is found", async () => {
	const r = rng(5), d = new MemDir(r), { mem, free } = machine(r);
	const a = await open(d);
	const s = await a.file.save(mem, free, { x: 1 });
	a.file.close();
	const file = d.bytes("snap"), used = file.slice(0, s.bytes);
	let slack = 0;
	for (let i = 0; i < 400; i++) {
		const at = Math.floor(r() * used.length);
		file.set(used);
		file[at]! ^= 1 << Math.floor(r() * 8);
		const b = await open(d);
		let ok = b.file.meta() !== null;
		const seen = await b.file.verify().then(() => true, () => false);
		if (!ok) assert.equal(seen, false);
		if (ok) ok = await b.file.load(new Uint8Array(PAGES * PAGE), 0).then(() => true, () => false);
		assert.equal(ok, seen, "verify() and load() agree");
		// Only the unused part of a head slot may change without a consequence.
		if (ok) {
			slack++;
			assert.ok(at < 8192, `byte ${at} changed and nothing saw it`);
		}
		b.file.close();
	}
	assert.ok(slack < 10);
});

test("an abort leaves no snapshot", async () => {
	// Longer than one batch of frames, so that the save gives way to the abort.
	const r = rng(9), d = new MemDir(r), mem = new Uint8Array(3000 * PAGE).fill(3);
	const a = await open(d);
	await a.file.save(mem, undefined, 1);
	assert.equal(a.file.present, true);
	const ac = new AbortController();
	const p = a.file.save(mem, undefined, 2, ac.signal);
	ac.abort(new Error("stop"));
	await assert.rejects(p, /stop/);
	assert.equal(a.file.present, false);
	a.file.close();
	assert.equal((await open(d)).file.present, false);
});

test("a crash at any write leaves the new snapshot, or none", async () => {
	const seeds = 25;
	let kept = 0, none = 0;
	for (let seed = 0; seed < seeds; seed++) {
		const r = rng(1000 + seed), old = machine(r), now = machine(r);
		for (let fuse = 0; ; fuse++) {
			const d = new MemDir(r);
			let a = await open(d);
			await a.file.save(old.mem, old.free, "old");
			const before = structuredClone(a.file.seq);
			d.fuse = fuse;
			let done = false;
			try {
				await a.file.save(now.mem, now.free, "new");
				done = true;
			} catch (e) {
				assert.ok(e instanceof Crash);
			}
			d.crash(r() < 0.3);
			a = await open(d);
			const meta = a.file.meta<string>(), dst = new Uint8Array(PAGES * PAGE);
			const loaded = meta !== null && await a.file.load(dst, 0).then(() => true, () => false);
			if (done) assert.equal(meta, "new");
			if (loaded) {
				// "old" can come back only if the first write of the new save did not reach the disk.
				assert.equal(Buffer.compare(dst, meta === "new" ? now.want : old.want), 0);
				kept++;
			} else none++;
			assert.ok(a.file.seq >= before - 1);
			a.file.close();
			if (done) break;
		}
	}
	console.log(`# ${kept} times a correct snapshot, ${none} times none`);
	assert.ok(kept > seeds && none > seeds);
});
