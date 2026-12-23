// SPDX-License-Identifier: 0BSD
// Two stops, one after the other, before a flush: the host has the newest
// state in its cache only, and the next start must not trust it. And a host
// that takes no write at a start.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backend, Home, SyncFile } from "../src/backend.ts";
import { readCkptHead } from "../src/ckpt.ts";
import { Codec } from "../src/codec.ts";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { CKPT } from "../src/format.ts";
import { dropImport, openDisk, stageImport, switchDisk, type DiskSpec } from "../src/home.ts";
import { exportDisk } from "../src/image.ts";
import { SLOT, encodeSlot } from "../src/slots.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, BLOCKS = 128, REF = { machine: "m" };
const SPEC: DiskSpec = { ...REF, size: BLOCKS * BLOCK, segment: 192 * K };
const OPTS: DiskOptions = { batch: 3, waitMs: 0 }, SMALL = { segment: 192 * K, batch: 3 };

const turns = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); };
const notCut = (e: unknown) => { if (!(e instanceof PowerCut)) throw e; };
const why = (e: Error) => `${e.name}: ${e.message}`;

async function contents(d: SegDisk): Promise<string> {
	const all = new Uint8Array(d.size);
	await d.read(0, [all]);
	return Array.from(changesIn(all)).filter((_, i) => i % 8 === 0).join();
}

async function machine(op: number): Promise<{ dir: ModelDir; home: Home; disk: SegDisk }> {
	const dir = new ModelDir(), home = dir.home(), { disk } = await openDisk(home, { ...SPEC, create: true }, OPTS);
	for (let i = 0; i < 20; i++) await disk.write(i * 5 * BLOCK, [dataOf(op + i, i * 5, 5)]);
	await disk.flush();
	return { dir, home, disk };
}

const image = async () => {
	const { disk } = await machine(500);
	return { bytes: new Uint8Array(await new Response(exportDisk(disk) as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer()), content: await contents(disk) };
};
const stream = (b: Uint8Array<ArrayBuffer>) => new Blob([b]).stream() as ReadableStream<Uint8Array>;

/** A machine that is off, with an import that waits for its switch. */
async function ready(bytes: Uint8Array<ArrayBuffer>): Promise<{ dir: ModelDir; old: string; dirName: string }> {
	const { dir, home, disk } = await machine(1), old = await contents(disk), s = await stageImport(home, REF, stream(bytes), SMALL);
	await disk.stop();
	return { dir, old, dirName: s.dir };
}

/** Changes of the files `name` that only the cache of the host has. */
const waiting = (dir: ModelDir, name: string) => [...dir.files].some(([n, f]) => n.endsWith(name) && f.pending.length > 0);

test("a switch, two stops, a start, and a power cut: the disk of the start stays", async () => {
	const { bytes, content } = await image();
	let cases = 0;
	for (let cut = 1, done = false; !done; cut++) for (let second = 1; ; second++) {
		let more = true;
		for (let seed = 1; seed <= 8 && more; seed++) {
			const { dir, old, dirName } = await ready(bytes);
			dir.cutAt = dir.calls + cut;
			done = await switchDisk(dir.home(), REF, dirName, 0).then(() => true, (e) => (notCut(e), false));
			dir.kill();
			more = waiting(dir, "current");
			if (!more) break;
			dir.cutAt = dir.calls + second;
			await openDisk(dir.home(), SPEC, OPTS).catch(notCut);
			await turns(5);
			dir.kill();
			more = waiting(dir, "current");
			if (!more) break;
			cases++;
			const seen = await openDisk(dir.home(), SPEC, OPTS).then(({ disk }) => contents(disk), why);
			assert.ok(seen === old || seen === content, seen);
			await turns(20);
			dir.powerCut(random(cut * 1000 + second * 10 + seed));
			assert.equal(await openDisk(dir.home(), SPEC, OPTS).then(({ disk }) => contents(disk), why), seen, `stop ${cut}, stop ${second}, seed ${seed}`);
		}
		if (!more) break;
	}
	assert.ok(cases > 50, `${cases} cases`);
});

test("a growth, two stops, a start, and a power cut: the size of the start stays", async () => {
	let cases = 0;
	for (let cut = 1, done = false; !done; cut++) for (let second = 1; ; second++) {
		const { dir, disk } = await machine(1);
		await disk.stop();
		dir.kill();
		dir.cutAt = dir.calls + cut;
		done = await openDisk(dir.home(), { ...SPEC, size: 2 * SPEC.size }, OPTS).then(() => true, (e) => (notCut(e), false));
		dir.kill();
		if (!waiting(dir, "super")) break;
		dir.cutAt = dir.calls + second;
		await openDisk(dir.home(), SPEC, OPTS).catch(notCut);
		dir.kill();
		if (!waiting(dir, "super")) break;
		cases++;
		const seen = (await openDisk(dir.home(), SPEC, OPTS)).disk.size;
		await turns(3);
		dir.powerCut(random(cut * 1000 + second));
		assert.equal((await openDisk(dir.home(), SPEC, OPTS)).disk.size, seen, `stop ${cut}, stop ${second}`);
	}
	assert.ok(cases > 5, `${cases} cases`);
});

/** A host that takes no write, also not over old bytes. */
function noWrites(home: Home): Home {
	const shut = (f: SyncFile): SyncFile => ({ ...f, write: () => { throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); } });
	const be = (b: Backend): Backend => ({ ...b, open: async (n, c) => shut(await b.open(n, c)) });
	return { ...home, top: be(home.top), dir: async (n, c) => be(await home.dir(n, c)) };
}

test("a stop at each call of a switch, and then a host that takes no write: the disk opens, and no directory goes that a slot can name", async () => {
	const { bytes, content } = await image();
	let two = 0;
	for (let cut = 1, done = false; !done; cut++) {
		const { dir, old, dirName } = await ready(bytes);
		dir.cutAt = dir.calls + cut;
		done = await switchDisk(dir.home(), REF, dirName, 0).then(() => true, (e) => (notCut(e), false));
		dir.kill();
		const slots = new Set([0, 4096].map((at) => /"dir":"(\w+)"/.exec(new TextDecoder().decode(dir.dump().current!.subarray(at, at + 4096)))![1]!));
		const { disk } = await openDisk(noWrites(dir.home()), { ...SPEC, size: 2 * SPEC.size }, OPTS), seen = await contents(disk);
		assert.ok(seen === old.padEnd(seen.length, ",0") || seen === content.padEnd(seen.length, ",0"), `stop ${cut}: ${seen}`);
		await turns(20);
		const dirs = await dir.home().dirs();
		if (slots.size === 2) two++;
		if (slots.size === 2) for (const d of slots) assert.ok(dirs.includes(d), `stop ${cut}: ${d} is gone`);
		// With space again, the next start ends the work.
		dir.kill();
		await openDisk(dir.home(), SPEC, OPTS);
		await turns(20);
		assert.equal((await dir.home().dirs()).length, 1);
	}
	assert.ok(two);
});

test("a drop of an import that begins: the import can end, and a switch to it stays", async () => {
	const { bytes, content } = await image(), { home, disk } = await machine(1);
	await disk.stop();
	let dropped: Promise<unknown> = Promise.resolve(), begun = () => {};
	const started = new Promise<void>((f) => { begun = f; });
	// The drop finds the directory before it has files, and its removal comes when the import has them open.
	const early: Home = { ...home, dir: (n) => home.dir(n, true), removeDir: async (n) => (await started, home.removeDir(n)) };
	const slow: Home = { ...home, dir: async (n, c) => {
		const be = await home.dir(n, c);
		dropped = dropImport(early, n);
		await turns(2);
		return { ...be, open: async (...x) => {
			const f = await be.open(...x);
			begun();
			return f;
		} };
	} };
	const s = await stageImport(slow, REF, stream(bytes), SMALL);
	await switchDisk(home, REF, s.dir, 0);
	await dropped;
	await new Promise((r) => setTimeout(r, 60));
	assert.equal(await openDisk(home, SPEC, OPTS).then(({ disk: d }) => contents(d), why), content);
});

/** The files of a home, with `f` around each file `name`. */
const wrapFile = (home: Home, name: string, wrap: (f: SyncFile) => SyncFile): Home => {
	const be = (b: Backend): Backend => ({ ...b, open: async (n, c) => (n === name ? wrap(await b.open(n, c)) : b.open(n, c)) });
	return { ...home, top: be(home.top), dir: async (n, c) => be(await home.dir(n, c)) };
};
const full = () => Object.assign(new Error("full"), { name: "QuotaExceededError" });

test("a slot that is larger than a sector: a write that a full host ended, the next try, and a power cut", async () => {
	const identity = Array.from({ length: 200 }, (_, i) => i.toString(36)).join("");
	for (let cut = 1; cut < 12; cut++) for (let seed = 1; seed <= 24; seed++) {
		const dir = new ModelDir();
		let count = -Infinity;
		const home = wrapFile(dir.home(), "super", (f) => ({ ...f, write: (b, o) => {
			// The second slot of the first change after the start: one sector, and then the host is full.
			if (++count !== 2) return f.write(b, o);
			f.write(b.subarray(0, 512), o);
			dir.cutAt = dir.calls + cut;
			throw full();
		} }));
		const { disk } = await openDisk(home, { ...SPEC, identity, create: true }, OPTS);
		count = 0;
		await Promise.resolve(disk.write(0, [dataOf(1, 0, 1)])).then(() => disk.flush()).catch(notCut);
		assert.ok(count >= 2);
		dir.off = true;
		await turns(2);
		dir.powerCut(random(cut * 100 + seed));
		assert.ok((await openDisk(dir.home(), SPEC, OPTS)).disk.complete, `stop ${cut}, seed ${seed}`);
	}
});

test("a slot that is larger than a sector: a switch that was stopped, a switch to a third disk, and a power cut", async () => {
	const { bytes } = await image(), c = new Codec([2 * SLOT]);
	for (let seed = 1; seed <= 48; seed++) {
		const { dir, dirName } = await ready(bytes), third = await stageImport(dir.home(), REF, stream(bytes), SMALL);
		// A later program has a long key before the name of the directory.
		const f = await dir.home().top.open("current", false), now = new Uint8Array(2 * SLOT);
		f.read(now, { at: 0 });
		const ref = JSON.parse(new TextDecoder().decode(now.subarray(64, SLOT)).replace(/\0+$/, "")) as { dir: string };
		for (const seq of [100, 101]) f.write(encodeSlot(c, c.buffers[0]!, "SEGHOME\n", { seq, refuse: 0, ignore: 0, ...{ later: "x".repeat(600), dir: ref.dir } }), { at: (seq & 1) * SLOT });
		f.flush();
		f.close();
		// Stop the first switch between its first write of the reference and the flush, and the second one too.
		for (const to of [dirName, third.dir]) {
			let writes = 0;
			const home = wrapFile(dir.home(), "current", (x) => ({ ...x, write: (b, o) => {
				if (++writes === 1) dir.cutAt = dir.calls + 2;
				return x.write(b, o);
			} }));
			await switchDisk(home, REF, to, 0).then(() => assert.fail("no stop"), notCut);
			if (to === dirName) dir.kill();
		}
		dir.powerCut(random(seed));
		assert.ok((await openDisk(dir.home(), SPEC, OPTS)).disk.complete, `seed ${seed}`);
	}
});

test("a host without space at the flush of the second slot: the disk opens", async () => {
	for (const name of ["super", "current"]) {
		const { bytes } = await image(), { dir, dirName } = await ready(bytes);
		dir.kill();
		if (name === "current") {
			let writes = 0;
			const home = wrapFile(dir.home(), name, (f) => ({ ...f, write: (b, o) => {
				if (++writes === 2) dir.cutAt = dir.calls;
				return f.write(b, o);
			} }));
			await switchDisk(home, REF, dirName, 0).then(() => assert.fail("no stop"), notCut);
			dir.kill();
		} else {
			const at = [...dir.files.keys()].filter((n) => n.endsWith("/super"));
			for (const n of at) dir.damage(n, SLOT + 100);
		}
		let writes = 0;
		const home = wrapFile(dir.home(), name, (f) => ({ ...f, write: (b, o) => (writes++, f.write(b, o)), flush: () => {
			if (writes === 1) throw full();
			f.flush();
		} }));
		assert.ok((await openDisk(home, SPEC, OPTS)).disk.complete);
		assert.ok(writes, name);
	}
});

test("a switch to the disk that is already current looks at it before it removes the others", async () => {
	const { bytes } = await image(), { dir, dirName } = await ready(bytes);
	await switchDisk(dir.home(), REF, dirName, 0);
	const other = await stageImport(dir.home(), REF, stream(bytes), SMALL);
	dir.damage(`${dirName}/super`, 100);
	dir.damage(`${dirName}/super`, SLOT + 100);
	await assert.rejects(switchDisk(dir.home(), REF, dirName, 0), { name: "CorruptDiskError" });
	await turns(20);
	assert.ok((await dir.home().dirs()).includes(other.dir));
});

test("two formats that a full host ended in the superblock, then a stop: the format can be done again", async () => {
	const bad: string[] = [];
	for (const how of ["kill", "cut"]) for (let seed = 1; seed <= 24; seed++) {
		const dir = new ModelDir();
		let left = Infinity;
		const be = dir.mount(), d = await SegDisk.open({ ...be, open: async (n, c) => {
			const f = await be.open(n, c);
			return n !== "super" ? f : { ...f, write: (b, o) => {
				if (--left > 0) return f.write(b, o);
				f.write(b.subarray(0, 512), o);
				throw full();
			} };
		} }, { ...OPTS, create: true });
		const F = (x: string) => ({ size: SPEC.size, segment: 192 * K, identity: x.repeat(700) });
		await d.format(F("o"));
		left = 2;
		await assert.rejects(d.format(F("a")));
		left = 1;
		await assert.rejects(d.format(F("b")));
		if (how === "kill") dir.kill();
		else dir.powerCut(random(seed));
		await SegDisk.open(dir.mount(), { ...OPTS, create: true }).then((x) => x.format(F("c")), (e) => { bad.push(`${how} ${seed}: ${(e as Error).name}: ${(e as Error).message}`); });
	}
	assert.deepEqual([...new Set(bad.map((x) => x.replace(/ \d+:/, ":")))], [], `${bad.length} of 48`);
});

/** Make a checkpoint as the first program wrote it: without the word that its writer looked at the names. */
function asFirst(d: SegDisk, slot: number): void {
	const { codec: { u8, dv }, store: { io, seed } } = d, f = d.keeper.files.ckpts[slot]!;
	assert.ok(readCkptHead(d.codec, io, f, seed, d.super.uid));
	dv.setUint32(io + 80, 0, true);
	dv.setUint32(io, d.codec.hash(io + 4, 4092, seed), true);
	f.write(u8.slice(io, io + 4096), { at: 0 });
	f.flush();
}

test("a disk of the first program: its names are made durable one time, also if nobody writes", async () => {
	const { dir, home, disk } = await machine(1);
	disk.keeper.checkpointNow();
	disk.keeper.checkpointNow();
	for (const slot of [0, 1]) asFirst(disk, slot);
	disk.close();
	let syncs = 0;
	const count = (be: Backend): Backend => ({ ...be, syncNames: async () => {
		syncs++;
		await be.syncNames();
	} }), counted: Home = { ...home, top: count(home.top), dir: async (n, c) => count(await home.dir(n, c)) };
	for (const want of [1, 1, 1]) {
		const { disk: d } = await openDisk(counted, SPEC, OPTS);
		await contents(d);
		await d.store.segs.prepare();
		await turns(10);
		await d.stop();
		assert.equal(syncs, want);
	}
	void dir;
});

test("a checkpoint file is missing, and the host takes no names: the disk opens and works, and writes no checkpoint before the name is durable", async () => {
	for (const first of [true, false]) {
		const { dir, disk } = await machine(1), want = await contents(disk), at = [...dir.files.keys()].find((n) => n.endsWith("/ckpt-a"))!.slice(0, -7);
		await disk.keeper.checkpoint();
		disk.keeper.secure();
		const other = `${at}/${CKPT[1 - disk.keeper.ckpt.slot]!}`;
		disk.close();
		dir.files.delete(other);
		let takes = false;
		const names = (home = dir.home()): Home => ({ ...home, dir: async (n, c) => {
			const be = await home.dir(n, c);
			return { ...be, syncNames: async () => {
				if (!takes) throw full();
				await be.syncNames();
			} };
		} });
		if (first) {
			// This session makes the file, and the next one finds it: its name is still not durable.
			const { disk: d } = await openDisk(names(), SPEC, OPTS);
			assert.equal(await contents(d), want);
			dir.kill();
			assert.ok(dir.files.has(other));
		}
		const { disk: d } = await openDisk(names(), SPEC, { ...OPTS, ckptBytes: 64 * K });
		assert.equal(await contents(d), want);
		await d.write(0, [dataOf(900, 0, 1)]);
		await d.flush();
		const { id } = d.keeper.ckpt;
		// The guest writes much more than the length of the log at which a checkpoint is due, and never waits for the name. A snapshot does not either.
		for (let i = 0; i < 60; i++) await d.write(i * BLOCK, [dataOf(901 + i, i, 1)]);
		await d.sealLater().done;
		assert.equal(d.failed, null);
		assert.ok(d.store.sinceCkpt > Math.max(64 * K, 16 * d.keeper.ckpt.size), String(d.store.sinceCkpt));
		await d.write(0, [dataOf(2000, 0, 1)]);
		await d.flush();
		const now = await contents(d);
		await assert.rejects(d.keeper.checkpoint(), { name: "QuotaExceededError" });
		assert.throws(() => d.keeper.checkpointNow(), /durable/);
		assert.equal(d.keeper.ckpt.id, id);
		takes = true;
		while (await d.maintain(false, () => turns(1)));
		assert.equal(d.keeper.ckpt.id, id + 1);
		dir.powerCut(random(7));
		const { disk: again } = await openDisk(dir.home(), SPEC, OPTS);
		assert.equal(await contents(again), now);
	}
});

for (const old of [false, true]) test(`names that a full host did not make durable, a checkpoint${old ? " of the first program" : ""}, a kill, a flushed write, a power cut`, async () => {
	const bad: string[] = [];
	for (let seed = 1; seed <= 40; seed++) {
		const dir = new ModelDir(), o = { ...OPTS, batch: 2, maxOpen: 6, ckptBytes: 96 * K };
		const d = await SegDisk.open(dir.mount(), { ...o, create: true });
		await d.format({ size: 1024 * BLOCK, segment: 192 * K });
		await d.write(0, [dataOf(1, 0, 16)]);
		await d.stop();
		dir.kill();
		// A session made one more segment and ended before syncNames().
		const n = [...dir.files.keys()].filter((x) => x.startsWith("seg-")).length, be0 = dir.mount(), names = [...dir.files.keys()].filter((x) => x.startsWith("seg-")).sort();
		const digits = names[0]!.length - 4, last = `seg-${String(n).padStart(digits, "0")}`;
		assert.ok(!dir.files.has(last), last);
		await be0.open(last, true);
		dir.kill();
		const noNames = (): Backend => { const be = dir.mount(); return { ...be, syncNames: async () => { throw full(); } }; };
		const e = await SegDisk.open(noNames(), { ...o, delay: async () => { await turns(1); } });
		await e.write(16 * BLOCK, [dataOf(2, 16, 1)]);
		// The first program did not note these names, and it had no word for that.
		if (old) e.store.segs.absent.clear();
		await e.keeper.checkpoint();
		e.keeper.secure();
		await e.flush();
		const { id, slot } = e.keeper.ckpt, h = e.keeper.files.ckpts[slot]!, seed = e.store.seed;
		const head = readCkptHead(e.codec, e.store.io, h, seed, e.super.uid)!;
		assert.equal(head.id, id);
		// An older program makes the names durable at its start only if there are more files than this.
		if (!old) assert.equal(head.slots, n);
		else asFirst(e, slot);
		dir.kill();
		const f = await SegDisk.open(noNames(), { ...o, delay: async () => { await turns(1); } }), done: number[] = [];
		for (let i = 0; i < 60; i++) {
			const w = Promise.resolve(f.write((32 + i * 16) * BLOCK, [dataOf(100 + i, 32 + i * 16, 16)])).then(() => f.flush()).then(() => true, () => false);
			if (!await Promise.race([w, turns(60).then(() => false)])) break;
			done.push(i);
		}
		const used = dir.files.get(last)!.size;
		dir.powerCut(random(seed));
		const got = await SegDisk.open(dir.mount(), o).then(async (g) => {
			for (const i of done) {
				const b = new Uint8Array(16 * BLOCK);
				await g.read((32 + i * 16) * BLOCK, [b]);
				if (Buffer.compare(b, dataOf(100 + i, 32 + i * 16, 16))) return `write ${i} is lost`;
			}
			return "";
		}, (x: Error) => `${x.name}: ${x.message}`);
		if (got) bad.push(`seed ${seed}, ${last} had ${used} bytes: ${got}`);
	}
	assert.deepEqual(bad.slice(0, 4), [], `${bad.length} of 40`);
});

test("a new checkpoint file: when the pool has made the names durable, a checkpoint is due for the guest again", async () => {
	const { dir, disk } = await machine(1), at = [...dir.files.keys()].find((n) => n.endsWith("/ckpt-a"))!.slice(0, -7);
	await disk.keeper.checkpoint();
	disk.keeper.secure();
	const other = `${at}/${CKPT[1 - disk.keeper.ckpt.slot]!}`;
	disk.close();
	dir.files.delete(other);
	let refuse = true;
	const home = dir.home(), { disk: d } = await openDisk({ ...home, dir: async (n, c) => {
		const be = await home.dir(n, c);
		return { ...be, syncNames: async () => {
			if (refuse) throw full();
			await be.syncNames();
		} };
	} }, SPEC, { ...OPTS, ckptBytes: 64 * K });
	assert.ok(d.keeper.newFiles);
	refuse = false;
	const { id } = d.keeper.ckpt;
	// Nobody calls maintain(). The log needs more files than the pool has.
	for (let i = 0; i < 400; i++) await d.write(i % 100 * BLOCK, [crypto.getRandomValues(new Uint8Array(BLOCK))]);
	assert.ok(!d.keeper.newFiles && d.keeper.ckpt.id > id + 5, `${d.keeper.ckpt.id - id} checkpoints`);
});

test("a slot that is larger than a sector: a growth that was stopped, a start that was stopped, and a power cut", async () => {
	const identity = Array.from({ length: 200 }, (_, i) => i.toString(36)).join("");
	for (let seed = 1; seed <= 48; seed++) {
		const dir = new ModelDir(), first = (await openDisk(dir.home(), { ...SPEC, identity, create: true }, OPTS)).disk;
		await first.write(0, [dataOf(1, 0, 1)]);
		await first.stop();
		dir.kill();
		// Each of the two sessions ends between its first write of a slot and the flush after it.
		for (const size of [2 * SPEC.size, 0]) {
			let writes = 0;
			const home = wrapFile(dir.home(), "super", (f) => ({ ...f, write: (b, o) => {
				if (++writes === 1) dir.cutAt = dir.calls + 2;
				return f.write(b, o);
			} }));
			await openDisk(home, { ...SPEC, size }, OPTS).then(({ disk }) => { if (!dir.off) disk.close(); }, notCut);
			assert.ok(writes, `no write for size ${size}`);
			dir.off = true;
			await turns(2);
			if (size) dir.kill();
		}
		dir.powerCut(random(seed));
		assert.ok((await openDisk(dir.home(), { ...SPEC, size: 0 }, OPTS)).disk.complete, `seed ${seed}`);
	}
});

test("a checkpoint notes a segment in the middle whose name is perhaps not durable", async () => {
	const { dir, home, disk } = await machine(1), { segs } = disk.store;
	await segs.extend(4);
	const s = segs.count - 3;
	assert.equal(segs.state[s], 0);
	segs.absent.add(s);
	await disk.keeper.checkpoint();
	disk.keeper.secure();
	disk.close();
	dir.kill();
	void home;
	const names = dir.home(), { disk: d } = await openDisk({ ...names, dir: async (n, c) => ({ ...await names.dir(n, c), syncNames: async () => { throw full(); } }) }, SPEC, OPTS);
	assert.deepEqual([...d.store.segs.absent], [s]);
	d.close();
});
