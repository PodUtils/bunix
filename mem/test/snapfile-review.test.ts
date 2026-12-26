// SPDX-License-Identifier: 0BSD
// Faults of a save that an outside review found (snapfile.ts, snaphead.ts, snapframes.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChunkStore, CHUNK } from "../src/chunkstore.ts";
import { Codec, FRAME_HEAD, PAGE } from "../src/codec.ts";
import { DATA } from "../src/snaphead.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { codecWasm, Crash, MemDir, rng } from "./util.ts";

const wasm = codecWasm();
const open = (d: MemDir, codec = new Codec(wasm)) => SnapFile.open(d, codec);
const memory = (pages: number, v = 1) => new Uint8Array(pages * PAGE).fill(v);
const back = async (s: SnapFile, bytes: number) => {
	const dst = new Uint8Array(bytes);
	await s.load(dst, 0);
	return dst;
};
/** The bytes of the file that has a save. */
const used = (d: MemDir) => FILES.map((f) => d.bytes(f)).find((b) => b.length > 8192)!;
/** The JSON of the head in a slot, if there is one. */
const head = (b: Uint8Array, slot: number) => {
	const at = slot * 4096, n = b.length > at ? new DataView(b.buffer, b.byteOffset + at).getUint32(16, true) : 0;
	return n ? JSON.parse(new TextDecoder().decode(b.subarray(at + 32, at + 32 + n))) as { seq: number; meta: number; named: boolean; parts: { at: number }[] } : null;
};

test("after a head that perhaps came to the disk, no other save uses its frames", async () => {
	for (let fuse = 1; fuse < 12; fuse++) for (let more = 0; more < 8; more++) for (const kill of [true, false]) {
		const d = new MemDir(rng(fuse * 100 + more)), a = memory(3), b = a.slice(), c = a.slice(), want = new Map([["A", a], ["B", b], ["C", c]]);
		b[0] = 2;
		c[PAGE] = 3;
		let s = await open(d);
		await s.save(a, undefined, "A");
		// The save fails at this call, for example in the flush of its head, and the next one begins at once.
		d.fuse = fuse;
		const good = await s.save(b, undefined, "B", { quick: true }).then(() => true, (e) => { assert.ok(e instanceof Crash); return false; });
		d.fuse = more;
		const last = await s.save(c, undefined, "C", { quick: true }).then(() => true, () => false);
		d.crash(kill);
		s = await open(d);
		const tag = s.meta<string>()!;
		assert.ok(want.has(tag) && (!last || tag === "C") && (!good || tag !== "A"), `calls ${fuse}, ${more}: ${tag}`);
		await s.verify();
		assert.deepEqual(await back(s, a.length), want.get(tag), `calls ${fuse}, ${more}: ${tag}`);
		s.close();
	}
});

test("a load that ends after a save does not bring old hashes back", async () => {
	const d = new MemDir(), s = await open(d), a = memory(1024), b = a.slice();
	b[0] = 2;
	await s.save(a, undefined, "A");
	const loading = s.load(new Uint8Array(a.length), 0);
	await s.save(b, undefined, "B", { quick: true });
	await loading;
	await s.save(a, undefined, "C", { quick: true });
	assert.deepEqual(await back(s, a.length), a);
	s.close();
});

test("the older head in a file counts when the meta block of the newer one is damaged", async () => {
	const d = new MemDir(), m = memory(2);
	let s = await open(d);
	await s.save(m, undefined, "A");
	m[0] = 2;
	await s.save(m, undefined, "B");
	s.close();
	const bytes = used(d), newest = [0, 1].map((n) => head(bytes, n)!.meta).sort((x, y) => y - x)[0]!;
	bytes[newest]! ^= 1;
	s = await open(d);
	assert.equal(s.meta(), "A");
	assert.deepEqual(await back(s, m.length), memory(2));
	s.close();
});

test("the check before the memory goes away sees each part", async () => {
	const d = new MemDir(), s = await open(d), m = memory(2);
	await s.save(m, undefined, "A");
	await s.save(m, undefined, "B", { quick: true });
	used(d)[DATA + FRAME_HEAD]! ^= 1;
	await assert.rejects(s.verify(), /damaged/);
	s.close();
});

test("a new save replaces a damaged first base from live memory", async (t) => {
	for (const quick of [false, true]) for (const damaged of [false, true]) {
		await t.test(`${quick ? "quick" : "checked"} save with ${damaged ? "damaged" : "intact"} base`, async () => {
			const d = new MemDir(), ram = memory(128);
			let s = await open(d);
			try {
				await s.save(ram, undefined, "A");
				await s.prove(s.current);
				if (damaged) used(d)[DATA + FRAME_HEAD]! ^= 1;
				ram[PAGE] = 9;
				const saved = await s.save(ram, undefined, "B", { quick });
				s.close();
				s = await open(d);
				assert.equal(s.meta(), "B");
				assert.deepEqual(await back(s, ram.length), ram);
				assert.equal(saved.pages, damaged ? 128 : 1);
			} finally {
				s.close();
			}
		});
	}
});

test("wrong bytes with a right checksum are no save, and the one before it stays", async () => {
	for (const quick of [false, true]) {
		const d = new MemDir(), codec = new Codec(wasm), real = codec.compress.bind(codec), m = memory(4);
		let s = await open(d, codec);
		await s.save(m, undefined, "A");
		m[PAGE] = 9;
		// Another part of the program changes a page on its way to the file.
		codec.compress = (n) => {
			codec.raw[5]! ^= 1;
			return real(n);
		};
		// Without time the save does not read itself back. Then the load sees it.
		if (quick) await s.save(m, undefined, "B", { quick });
		else await assert.rejects(s.save(m, undefined, "B"), /damaged/);
		s.close();
		s = await open(d);
		assert.equal(s.meta(), quick ? "B" : "A");
		if (quick) {
			await assert.rejects(back(s, m.length), /damaged/);
			await s.reject();
			s.close();
			s = await open(d);
		}
		assert.equal(s.meta(), "A");
		assert.deepEqual(await back(s, m.length), memory(4));
		s.close();
	}
});

test("a damaged frame of the newest save leaves the one before it", async () => {
	for (const all of [false, true]) {
		const d = new MemDir(), m = memory(600);
		let s = await open(d);
		await s.save(m, undefined, "A");
		if (all) {
			// A new worker does not know the pages, so it saves all of them, in the other file.
			s.close();
			s = await open(d);
		}
		m[0] = 2;
		await s.save(m, undefined, "B", { quick: true });
		s.close();
		const h = FILES.flatMap((f) => [0, 1].map((n) => ({ f, h: head(d.bytes(f), n) }))).filter((x) => x.h).sort((x, y) => y.h!.seq - x.h!.seq)[0]!;
		d.bytes(h.f)[h.h!.parts.at(-1)!.at + 546]! ^= 1;
		s = await open(d);
		assert.equal(s.meta(), "B");
		await assert.rejects(back(s, m.length), /damaged/);
		await s.reject();
		s.close();
		s = await open(d);
		assert.equal(s.meta(), "A");
		assert.deepEqual(await back(s, m.length), memory(600));
		s.close();
	}
});

test("an error while the old save is emptied is no failed save", async () => {
	const d = new MemDir(), real = d.open.bind(d);
	let fail = false;
	d.open = async (name, create, shared) => {
		const f = await real(name, create, shared), truncate = f.truncate.bind(f);
		f.truncate = (n) => {
			if (fail && name === FILES[0]) throw new Error("truncate failed");
			truncate(n);
		};
		return f;
	};
	let s = await open(d);
	await s.save(memory(1), undefined, "A");
	s.close();
	s = await open(d);
	fail = true;
	await s.save(memory(1, 3), undefined, "B");
	assert.equal(s.meta(), "B");
	s.close();
});

test("a file of another form is not empty, and stays until this release runs", async () => {
	const magic1 = (b: Uint8Array) => b.set(new TextEncoder().encode("BXSNAPH1"), 4096);
	for (const change of [magic1, (b: Uint8Array) => b.set([9], 4096 + 8), (b: Uint8Array) => b.set([128], 4096 + 12)]) {
		const d = new MemDir(), codec = new Codec(wasm);
		let s = await open(d, codec);
		await s.save(memory(1), undefined, "newer");
		s.close();
		const b = d.bytes(FILES[0]);
		b.copyWithin(4096, 0, 4096);
		b.fill(0, 0, 4096);
		change(b);
		const dv = new DataView(b.buffer, b.byteOffset + 4096);
		dv.setBigUint64(24, 0n, true);
		dv.setBigUint64(24, codec.hash(b.slice(4096, 8192)), true);
		const was = b.slice();
		s = await open(d);
		assert.deepEqual([s.present, s.foreign], [false, true]);
		await s.trim();
		// A save goes to the other file, and the two can be there.
		await s.save(memory(1, 7), undefined, "ours", { quick: true });
		assert.deepEqual(d.bytes(FILES[0]), was);
		s.close();
		s = await open(d);
		assert.deepEqual([s.present, s.foreign], [true, true]);
		await s.save(memory(1, 8), undefined, "ours again").catch(() => {});
		assert.deepEqual(d.bytes(FILES[0]), was, "also a save of all pages does not take its place");
		await s.dropOthers();
		assert.deepEqual([s.present, s.foreign], [false, false], "this worker has no save of its own");
		s.close();
	}
});

test("two operations at once wait for each other", async () => {
	const d = new MemDir(), s = await open(d), a = memory(3000), b = memory(3000, 2);
	const all = await Promise.all([s.save(a, undefined, "A"), s.save(b, undefined, "B"), s.verify(), back(s, a.length), s.dropOthers(), s.trim()]);
	assert.deepEqual(all[3], b);
	assert.equal(s.meta(), "B");
	s.close();
});

test("the image that arrives during a save changes no saved page, also with one codec for both", async () => {
	const codec = new Codec(wasm), snap = await open(new MemDir(), codec), store = await ChunkStore.open(new MemDir(), codec, { id: { sha256: "a".repeat(64), size: 64 * CHUNK } });
	const pages = 20_000, mem = new Uint8Array(pages * PAGE);
	for (let p = 0; p < pages; p++) mem.fill(1 + p % 250, p * PAGE, (p + 1) * PAGE);
	await snap.save(mem, undefined, { n: 1 });
	mem.fill(251, 0, PAGE);
	let run = true, c = 0;
	const download = (async () => {
		while (run) {
			codec.raw.fill(0xee);
			store.store(c++ % 64);
			await new Promise((r) => setImmediate(r));
		}
	})();
	try {
		await snap.save(mem, undefined, { n: 2 });
		await snap.verify();
	} finally {
		run = false;
		await download;
	}
	assert.equal(Buffer.compare(await back(snap, mem.length), mem), 0);
});

/** A directory whose new names are on the disk only after syncNames(). */
class NameDir extends MemDir {
	safe = new Set<string>();
	/** Holds syncNames() until it settles. */
	wait: Promise<void> = Promise.resolve();
	syncs = 0;
	override async syncNames(): Promise<void> {
		this.syncs++;
		await this.wait;
		for (const n of this.files.keys()) this.safe.add(n);
	}
	cut(): void {
		this.crash();
		for (const n of this.files.keys()) if (!this.safe.has(n)) this.files.delete(n);
	}
}

/** Wait until `fn` is true, some turns of the event loop later. */
const soon = async (fn: () => boolean) => {
	for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
	assert.ok(fn());
};
/** Whether the newest head in the files says that the names are safe. */
const signed = (d: MemDir) => FILES.flatMap((f) => [0, 1].map((n) => head(d.bytes(f), n))).filter((h) => h).sort((x, y) => y!.seq - x!.seq)[0]!.named;

test("the first save counts at once, and says when the names of its files survive a power cut", async () => {
	const d = new NameDir(), go = Promise.withResolvers<void>();
	d.wait = go.promise;
	let s = await open(d);
	assert.equal((await s.save(memory(3), undefined, "A")).named, false);
	// The browser ends now, without a power cut.
	s.close();
	d.crash(true);
	d.wait = Promise.resolve();
	s = await open(d);
	assert.equal(s.meta(), "A");
	assert.deepEqual(await back(s, 3 * PAGE), memory(3));
	s.close();
	// The names are safe later, and the save gets a head that says so.
	const e = new NameDir(), later = Promise.withResolvers<void>();
	e.wait = later.promise;
	s = await open(e);
	await s.save(memory(3), undefined, "A");
	const which = s.current;
	assert.equal(signed(e), false);
	let gone = false;
	const leave = s.prove(which).then(() => (gone = true));
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(gone, false, "the memory stays until then");
	later.resolve();
	await leave;
	await soon(() => signed(e));
	assert.equal(s.current, which, "it is the same save");
	s.close();
	e.cut();
	s = await open(e);
	assert.equal(s.meta(), "A");
	assert.deepEqual(await back(s, 3 * PAGE), memory(3));
	assert.equal(e.syncs, 1, "a later visit does not do it again");
	// One damaged head: the other one of the same save counts. Damaged pages: both go.
	await s.reject();
	assert.equal(s.meta(), "A");
	used(e)[8192 + 550]! ^= 1;
	await s.reject();
	assert.equal(s.present, false);
	s.close();
	s = await open(e);
	assert.equal(s.present, false);
	s.close();
});

test("a save of the changes, and a power cut at each moment, after a save with two heads", async () => {
	for (let fuse = 0; fuse < 12; fuse++) {
		const d = new NameDir(rng(fuse)), s = await open(d), a = memory(40), b = memory(40);
		b[5 * PAGE] = 9;
		await s.save(a, undefined, "A");
		await soon(() => signed(d));
		d.fuse = fuse;
		const done = await s.save(b, undefined, "B").then(() => true, () => false);
		d.cut();
		const t = await open(d), tag = t.meta();
		assert.ok(tag === "B" || !done && tag === "A", `${fuse}: ${tag}`);
		assert.deepEqual(await back(t, a.length), tag === "A" ? a : b);
		t.close();
	}
});

test("a head that is only in the cache of the system does not replace a save on the disk", async () => {
	for (const quick of [false, true]) {
		const d = new MemDir(() => 0), real = d.open.bind(d);
		let fail = false;
		d.open = async (name, create, shared) => {
			const f = await real(name, create, shared), flush = f.flush.bind(f);
			let last = 8192;
			const write = f.write.bind(f);
			f.write = (b, o) => ((last = o.at), write(b, o));
			f.flush = () => {
				if (fail && last < 8192) throw new Crash("the head is not flushed");
				flush();
			};
			return f;
		};
		let s = await open(d);
		await s.save(memory(2), undefined, "A");
		s.close();
		s = await open(d);
		fail = true;
		await assert.rejects(s.save(memory(2, 2), undefined, "B"), Crash);
		s.close();
		fail = false;
		// The tab ended, and the next one sees B. Its save is cut after the data.
		s = await open(d);
		assert.equal(s.meta(), "B");
		const ac = new AbortController();
		await assert.rejects(s.save(memory(2, 3), undefined, { toJSON: () => (ac.abort(new Error("cut")), "C") }, { quick, signal: ac.signal }), /cut/);
		d.crash();
		s = await open(d);
		const tag = s.meta<string>()!;
		assert.ok(tag === "A" || tag === "B", tag);
		assert.deepEqual(await back(s, 2 * PAGE), memory(2, tag === "A" ? 1 : 2));
		s.close();
	}
});

test("the check before the memory goes away reads the head and the meta block again", async () => {
	for (const at of [30, 4000, -1]) {
		const d = new MemDir(), s = await open(d);
		await s.save(memory(2), undefined, "A");
		await s.save(memory(2, 2), undefined, "B");
		const b = used(d), slot = [0, 1].sort((x, y) => head(b, y)!.seq - head(b, x)!.seq)[0]!;
		b[at < 0 ? b.length - 1 : slot * 4096 + at]! ^= 1;
		const both = await Promise.allSettled([s.prove(s.current), s.prove(s.current)]);
		assert.deepEqual(both.map((x) => x.status), ["rejected", "rejected"]);
		assert.equal(s.meta(), "A", "only the damaged save goes");
		s.close();
	}
});

test("an error of the drive says nothing about a save", async () => {
	const d = new MemDir(), real = d.open.bind(d);
	let fail = false;
	d.open = async (name, create, shared) => {
		const f = await real(name, create, shared), read = f.read.bind(f);
		f.read = (b, o) => {
			if (fail) throw new DOMException("read", "InvalidStateError");
			return read(b, o);
		};
		return f;
	};
	const s = await open(d);
	await s.save(memory(2), undefined, "A");
	fail = true;
	await assert.rejects(s.prove(s.current), /read/);
	fail = false;
	assert.equal(s.meta(), "A");
	await s.prove(s.current);
	d.full = true;
	await assert.rejects(s.reject());
	d.full = false;
	assert.equal(s.meta(), "A", "it could not be removed, so it still counts");
	s.close();
	await assert.rejects(s.save(memory(2), undefined, "B"), /closed/);
});

for (const durable of [false, true]) {
	test("a recreated file needs its own name barrier, completed: " + durable, async () => {
		const dir = new NameDir(rng(72));
		let snap = await open(dir);
		await snap.save(memory(4), undefined, "A");
		await snap.prove(snap.current);
		snap.close();

		const spare = FILES.find(name => dir.bytes(name).length === 0)!;
		assert.ok(spare);
		await dir.remove(spare);
		dir.safe.delete(spare);
		const gate = Promise.withResolvers<void>();
		dir.wait = gate.promise;
		// Another worker can inherit the new file before its name is durable.
		snap = await open(dir);
		snap.close();
		snap = await open(dir);
		try {
			await snap.save(memory(4, 2), undefined, "B");
			if (durable) {
				gate.resolve();
				await snap.prove(snap.current);
			}
			await snap.trim();
		} finally { snap.close(); }
		dir.cut();
		snap = await open(dir);
		try {
			assert.equal(snap.meta(), durable ? "B" : "A");
			assert.deepEqual(await back(snap, 4 * PAGE), memory(4, durable ? 2 : 1));
		} finally {
			snap.close();
			gate.resolve();
		}
	});
}

test("a second opener gets both files when close completes", async () => {
	const dir = new NameDir(), snap = await open(dir);
	await snap.save(memory(4), undefined, "A");
	await snap.prove(snap.current);
	const cancelled = assert.rejects(snap.verify(), /files of the saves are closed/);
	await snap.close();
	const reopened = await SnapFile.open(dir, new Codec(wasm), 0);
	try {
		assert.equal(reopened.meta(), "A");
	} finally {
		reopened.close();
		await cancelled;
	}
});
