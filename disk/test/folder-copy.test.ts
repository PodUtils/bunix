// SPDX-License-Identifier: 0BSD
// A copy of a disk in a directory of the user (folder-copy.ts): what an
// update writes, a stop at any call on both sides, damage, and the steps
// back of a disk after a damaged checkpoint.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { copiesIn, stageCopy, updateCopy, type CopyIndex, type Known, type UserDir } from "../src/folder-copy.ts";
import { openDisk, switchDisk } from "../src/home.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, BLOCKS = 1024, SIZE = BLOCKS * BLOCK, SEGMENT = 192 * K, REF = { machine: "a-machine" }, NEW = { machine: "another-one" };
/** More of them: SEEDS=1000 node --test ... */
const SEEDS = Number(process.env.SEEDS ?? 24);
const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 6, ckptBytes: 96 * K };

/** A directory of the user in memory. After `calls` more calls the drive is unplugged. */
class MemoryDir implements UserDir {
	files = new Map<string, Uint8Array>();
	calls = Infinity;
	written = 0;
	#step(): void {
		if (--this.calls < 0) throw Object.assign(new Error("the drive is away"), { name: "NotFoundError" });
	}
	async list() {
		this.#step();
		return [...this.files.keys()];
	}
	async size(n: string) {
		this.#step();
		return this.files.get(n)?.length ?? null;
	}
	async read(n: string, at: number, len: number) {
		this.#step();
		return this.files.get(n)!.slice(at, at + len);
	}
	async write(n: string, pieces: AsyncIterable<Uint8Array>) {
		const all: Uint8Array[] = [];
		for await (const p of pieces) {
			this.#step();
			all.push(p.slice());
		}
		this.#step();
		this.files.set(n, new Uint8Array(Buffer.concat(all)));
		this.written += this.files.get(n)!.length;
	}
	async remove(n: string) {
		this.#step();
		this.files.delete(n);
	}
}

const open = async (dir: ModelDir, ref = REF) => (await openDisk(dir.home(), { ...ref, size: 0 }, OPTS)).disk;

async function make(o: { later?: boolean } = {}): Promise<{ dir: ModelDir; d: SegDisk }> {
	const dir = new ModelDir(o), { disk: d } = await openDisk(dir.home(), { ...REF, create: true, size: SIZE, segment: SEGMENT, identity: "the image" }, OPTS);
	return { dir, d };
}

async function all(d: SegDisk): Promise<Uint8Array> {
	const b = new Uint8Array(d.size);
	await d.read(0, [b]);
	return b;
}

/** The disk that another PC gets from the folder. */
async function restore(user: UserDir): Promise<{ d: SegDisk; index: CopyIndex; lost: boolean }> {
	const dir = new ModelDir(), s = await stageCopy(dir.home(), NEW, user);
	await switchDisk(dir.home(), NEW, s.dir);
	// The names and the content are durable: a power cut after the restore changes nothing.
	dir.powerCut(random(1));
	return { d: await open(dir, NEW), index: s.index, lost: s.lost };
}

/** Random work of a guest on a disk and on a flat copy. */
function guest(r: () => number, first = 0) {
	const flat = new Uint8Array(SIZE);
	let op = first;
	return { flat, async work(d: SegDisk, n: number) {
		for (let i = 0; i < n; i++) {
			const len = 1 + Math.floor(r() * 24), at = Math.floor(r() * (BLOCKS - len)), data = r() < 0.2 ? new Uint8Array(len * BLOCK) : dataOf(++op, at, len);
			await d.write(at * BLOCK, [data]);
			flat.set(data, at * BLOCK);
			if (r() < 0.05) await d.maintain(true);
		}
		await d.flush();
	} };
}

const same = (a: Uint8Array, b: Uint8Array): boolean => !Buffer.compare(a, b);

test("each update gives the content of its moment, and the older state is there too", async () => {
	for (let seed = 1; seed <= SEEDS; seed++) {
		const r = random(seed), user = new MemoryDir(), g = guest(r);
		let { dir, d } = await make({ later: r() < 0.5 }), before: Uint8Array | null = null;
		for (let i = 0; i < 6; i++) {
			await g.work(d, 5 + Math.floor(r() * 60));
			const now = g.flat.slice(), point = await updateCopy(user, d, { about: { round: i } });
			assert.ok(point.all > 0);
			const { d: e, index } = await restore(user);
			assert.deepEqual([index.about, same(await all(e), now), e.super.identity, e.super.machine], [{ round: i }, true, "the image", NEW.machine], `seed ${seed}, round ${i}`);
			assert.notEqual(e.super.id, d.super.id);
			// The restored disk works, and it is a disk of its own.
			await e.write(0, [dataOf(7, 0, 1)]);
			await e.stop();
			if (before) {
				const old = new MemoryDir();
				old.files = new Map([...user.files].filter(([n, b]) => !n.startsWith("index") || !new TextDecoder().decode(b).includes(`"seq":${index.seq},`)));
				const x = await restore(old);
				assert.ok(same(await all(x.d), before), `seed ${seed}, round ${i}: the state before`);
			}
			before = now;
			const k = r();
			if (k < 0.3) {
				await d.stop();
				dir.kill();
			} else if (k < 0.6) dir.kill();
			else if (k < 0.8) dir.powerCut(r);
			if (k < 0.8) {
				d = await open(dir);
				g.flat.set(await all(d));
			}
		}
	}
});

test("a small change costs little, and the files stay few", async () => {
	const { d } = await make(), user = new MemoryDir(), g = guest(random(2));
	await g.work(d, 300);
	const first = await updateCopy(user, d, { about: null });
	let written = 0;
	for (let i = 0; i < 40; i++) {
		await d.write((i * 37 % BLOCKS) * BLOCK, [dataOf(5000 + i, i * 37 % BLOCKS, 1)]);
		const x = await updateCopy(user, d, { about: null });
		written += x.bytes;
	}
	const table = 40 * (d.info().ckptSize! + 12 * K);
	assert.ok(written - table < 40 * 5 * BLOCK * 3, `${written} bytes for 40 changes of one block, ${table} of them for tables; ${first.bytes} for the first copy`);
	const [now] = await copiesIn(user);
	assert.ok(now!.segments.every((s) => s.pieces.length <= 8), "pieces");
	assert.ok(user.files.size <= 2 + 2 * (2 + now!.segments.length + 8), `${user.files.size} files`);
	const nothing = await updateCopy(user, d, { about: null });
	assert.equal(nothing.files, 2);
});

test("the drive goes away at any call: a complete state is there, and the next update repairs the copy", async () => {
	for (let seed = 1; seed <= SEEDS * 3; seed++) {
		const r = random(seed), user = new MemoryDir(), g = guest(r), { d } = await make();
		await g.work(d, 40);
		await updateCopy(user, d, { about: 1 });
		const one = g.flat.slice();
		await g.work(d, 20);
		user.calls = Math.floor(r() * 60);
		const done = await updateCopy(user, d, { about: 2 }).then(() => true, (e) => {
			assert.equal((e as Error).name, "NotFoundError", String((e as Error).stack));
			return false;
		});
		user.calls = Infinity;
		const got = await all((await restore(user)).d);
		assert.ok(same(got, g.flat) || !done && same(got, one), `seed ${seed}`);
		assert.equal(d.keeper.holds, 0);
		await g.work(d, 5);
		await updateCopy(user, d, { about: 3 });
		assert.ok(same(await all((await restore(user)).d), g.flat), `seed ${seed}: the next update`);
	}
});

test("a crash of the disk at any call between two updates, and damaged checkpoints", async () => {
	let cuts = 0, back = 0;
	for (let seed = 1; seed <= SEEDS * 6; seed++) {
		const r = random(seed), user = new MemoryDir(), g = guest(r), { dir, d: first } = await make({ later: r() < 0.5 });
		let d = first;
		await g.work(d, 30);
		for (let i = 0; i < 3; i++) {
			await updateCopy(user, d, { about: i });
			dir.cutAt = dir.calls + 1 + Math.floor(r() * 500);
			try {
				await g.work(d, 60);
				await d.keeper.checkpoint();
				await updateCopy(user, d, { about: "x" });
			} catch (e) {
				assert.ok(dir.off, String((e as Error).stack));
				cuts++;
			}
			if (r() < 0.6) dir.powerCut(r);
			else dir.kill();
			if (r() < 0.5) {
				// The newest checkpoint is damaged later: the disk goes back to the older one, if its log is still there.
				const name = (await dir.home().dirs())[0]!, ids = ["ckpt-a", "ckpt-b"].map((n) => new DataView(dir.dump()[`${name}/${n}`]!.buffer).getUint32(20, true)), newest = ids[0]! > ids[1]! ? "ckpt-a" : "ckpt-b", at = (r() < 0.5 ? 40 : 4096 + 40) + i;
				// Another byte each time: the same damage two times is no damage.
				const copy = new ModelDir();
				copy.load(dir.dump());
				copy.damage(`${name}/${newest}`, at);
				if (await open(copy).then(async (x) => (await all(x), x.close(), true)).catch(() => false)) {
					dir.damage(`${name}/${newest}`, at);
					back++;
				}
			}
			d = await open(dir);
			g.flat.set(await all(d));
			await g.work(d, 10);
			await updateCopy(user, d, { about: i });
			assert.ok(same(await all((await restore(user)).d), g.flat), `seed ${seed}, round ${i}`);
		}
	}
	assert.ok(cuts > SEEDS && back > SEEDS, `${cuts} cuts, ${back} times back`);
});

test("a file of the newest state is lost before the next update: the update repairs it", async () => {
	const { d } = await make(), user = new MemoryDir(), g = guest(random(12));
	await g.work(d, 40);
	await updateCopy(user, d, { about: 1 });
	const before = new Set(user.files.keys());
	await g.work(d, 60);
	await updateCopy(user, d, { about: 2 });
	for (const lost of [...user.files.keys()].filter((n) => n.startsWith("seg-") && !before.has(n))) {
		user.files.delete(lost);
		await updateCopy(user, d, { about: 3 });
		const { d: e, index } = await restore(user);
		assert.deepEqual([index.about, same(await all(e), g.flat)], [3, true], lost);
	}
});

test("other files, another disk and another writer in the folder", async () => {
	const { d } = await make(), { d: other } = await make(), user = new MemoryDir(), g = guest(random(13)), own = new Map([["seg-2024.bin", 1], ["ckpt-notes.bin", 2], ["photo.jpg", 3]].map(([n, x]) => [n as string, new Uint8Array(9).fill(x as number)]));
	for (const [n, b] of own) user.files.set(n, b);
	await g.work(d, 40);
	for (let i = 0; i < 3; i++) await updateCopy(user, d, { about: i });
	for (const [n, b] of own) assert.deepEqual(user.files.get(n), b, n);
	await assert.rejects(updateCopy(user, other, { about: 0 }), { name: "OtherCopyError" });
	assert.ok(same(await all((await restore(user)).d), g.flat));
	// A second writer has written two states before the first one removes old files.
	const list = user.list.bind(user);
	let held: (() => void) | null = null;
	user.list = async () => { user.list = list; await new Promise<void>((f) => { held = f; }); return list(); };
	const slow = updateCopy(user, d, { about: "slow" });
	while (!held) await new Promise((f) => setImmediate(f));
	await g.work(d, 5);
	await updateCopy(user, d, { about: "fast 1" });
	await updateCopy(user, d, { about: "fast 2" });
	(held as () => void)();
	await slow;
	assert.ok(same(await all((await restore(user)).d), g.flat), "after the late removal");
	assert.equal((await copiesIn(user)).length, 2);
	const old = new MemoryDir();
	old.files = new Map([...user.files].filter(([n]) => n !== `index-${"ba"[(user.files.size, 0)]}.json`));
	await restore(old);
	await assert.rejects(updateCopy(user, other, { about: 0, replace: "another one" }), { name: "OtherCopyError", disk: d.super.id });
	assert.equal((await updateCopy(user, other, { about: 0, replace: d.super.id })).left, false);
	assert.deepEqual((await copiesIn(user)).map((x) => x.disk.id), [other.super.id], "nothing of the other disk is left");
	await updateCopy(user, other, { about: 1 });
	// The yes was for one disk and one time.
	await assert.rejects(updateCopy(user, d, { about: 2, replace: "x" }), { name: "OtherCopyError" });
	for (const [n, b] of own) assert.deepEqual(user.files.get(n), b, n);
});

test("an I/O error during the step that fixes the state holds nothing", async () => {
	const { d } = await make(), user = new MemoryDir(), g = guest(random(14));
	await g.work(d, 20);
	const f = d.keeper.files.ckpts, read = f.map((x) => x.read);
	// The size is right in the list, but the file gives less.
	const secure = d.keeper.secure.bind(d.keeper);
	d.keeper.secure = () => { secure(); f.forEach((x) => { x.read = (b, o) => (o.at ? 0 : Math.min(b.length, 4096)); }); };
	await assert.rejects(updateCopy(user, d, { about: 0 }), { name: "CorruptDiskError" });
	d.keeper.secure = secure;
	f.forEach((x, i) => { x.read = read[i]!; });
	assert.equal(d.keeper.holds, 0);
	assert.equal(user.files.size, 0);
	await updateCopy(user, d, { about: 0 });
	assert.ok(same(await all((await restore(user)).d), g.flat));
});

test("damage in the folder is found, and the older state is used if it is good", async () => {
	const user = new MemoryDir(), g = guest(random(3)), { d } = await make(), r = random(4);
	await g.work(d, 60);
	await updateCopy(user, d, { about: 1 });
	const one = g.flat.slice();
	await g.work(d, 30);
	await updateCopy(user, d, { about: 2 });
	const files = new Map(user.files);
	let older = 0, none = 0;
	for (let i = 0; i < 200; i++) {
		user.files = new Map(files);
		const names = [...files.keys()], n = names[Math.floor(r() * names.length)]!, b = files.get(n)!.slice(), k = r();
		if (k < 0.2) user.files.delete(n);
		else if (k < 0.4) user.files.set(n, b.slice(0, Math.floor(r() * b.length)));
		else {
			b[Math.floor(r() * b.length)]! ^= 1 << Math.floor(r() * 8);
			user.files.set(n, b);
		}
		try {
			const got = await all((await restore(user)).d);
			if (!same(got, g.flat)) {
				assert.ok(same(got, one), `damage ${i} of ${n}: wrong data, change ${changesIn(got)[0]}`);
				older++;
			}
		} catch (e) {
			assert.equal((e as Error).name, "CorruptDiskError", String((e as Error).stack));
			none++;
		}
	}
	assert.ok(older > 10 && none > 2, `${older} times the older state, ${none} times nothing`);
});

/** A folder that knows when its files changed, as the browser does. It counts the bytes that are read. */
class TimedDir extends MemoryDir {
	now = 1e12;
	times = new Map<string, number>();
	bytes = 0;
	async time(name: string) { return this.files.has(name) ? this.times.get(name) ?? 0 : null; }
	override async write(name: string, pieces: AsyncIterable<Uint8Array>) {
		await super.write(name, pieces);
		this.times.set(name, this.now);
	}
	override async read(name: string, at: number, n: number) {
		const b = await super.read(name, at, n);
		if (!name.startsWith("index")) this.bytes += b.length;
		return b;
	}
}

test("each file is compared once in a visit, and all of them again after an error", async (t) => {
	const { d } = await make(), user = new TimedDir(), g = guest(random(15)), known: Known = new Map();
	t.mock.method(Date, "now", () => user.now);
	const step = async (work: number) => {
		await g.work(d, work);
		user.now += 100_000;
		user.bytes = 0;
		const r = await updateCopy(user, d, { about: 0, known });
		return { ...r, read: user.bytes };
	};
	const first = await step(80), small = await step(1);
	assert.ok(first.read >= first.all && small.read < first.read / 2, `${first.read} of ${first.all}, then ${small.read} of ${small.all}`);
	// The same length and another time: it is read, and repaired.
	const [x] = await copiesIn(user), name = x!.segments[0]!.pieces[0]!.file;
	user.files.set(name, new Uint8Array(user.files.get(name)!.length));
	user.times.set(name, ++user.now);
	await step(1);
	assert.ok(same(await all((await restore(user)).d), g.flat));
	const list = user.list.bind(user), write = user.write.bind(user);
	user.write = async () => { throw Object.assign(new Error("away"), { name: "NotFoundError" }); };
	await g.work(d, 1);
	await assert.rejects(updateCopy(user, d, { about: 0, known }), { name: "NotFoundError" });
	Object.assign(user, { list, write });
	assert.equal(known.size, 0);
	const again = await step(0);
	assert.ok(again.read >= again.all, "after an error all is read");
});

test("a drive that loses the newest files after some quick updates still has a whole state", async (t) => {
	const { d } = await make(), user = new TimedDir(), g = guest(random(16));
	t.mock.method(Date, "now", () => user.now);
	await g.work(d, 60);
	await updateCopy(user, d, { about: "settled" });
	const durable = new Map(user.files), flat = g.flat.slice();
	user.now += 100_000;
	for (let i = 0; i < 4; i++) {
		await g.work(d, 20);
		user.now += 3000;
		await updateCopy(user, d, { about: i });
	}
	assert.ok(same(await all((await restore(user)).d), g.flat));
	// The stick is pulled out: no file of the last seconds came to it.
	for (const n of [...user.files.keys()]) if (!durable.has(n)) user.files.set(n, new Uint8Array(user.files.get(n)!.length));
	const back = await restore(user);
	assert.deepEqual([back.index.about, same(await all(back.d), flat)], ["settled", true]);
});

test("a file with the name of an index that is not ours stops the copy, and nothing changes", async () => {
	const { d } = await make(), user = new MemoryDir(), g = guest(random(17));
	await g.work(d, 10);
	user.files.set("index-b.json", new TextEncoder().encode("{\"my\": \"own\"}"));
	const before = new Map(user.files);
	await assert.rejects(updateCopy(user, d, { about: 0 }), { name: "ForeignFileError" });
	assert.deepEqual(user.files, before);
});

test("the copy of another disk is replaced with care: it opens until the drive has the new one", async (t) => {
	const { d: a } = await make(), { d: b } = await make(), user = new TimedDir(), ga = guest(random(18)), gb = guest(random(19));
	t.mock.method(Date, "now", () => user.now);
	await ga.work(a, 40);
	await gb.work(b, 40);
	await updateCopy(user, a, { about: "A" });
	const durable = new Map(user.files), o = { replace: a.super.id, leave: true };
	user.now += 100_000;
	assert.equal((await updateCopy(user, b, { about: "B1", ...o })).left, true);
	user.now += 5000;
	assert.equal((await updateCopy(user, b, { about: "B2", ...o })).left, true, "still too soon");
	assert.ok(same(await all((await restore(user)).d), gb.flat), "the new one is the newest");
	// The stick is pulled out now: what was removed is gone, and what is new has only its length.
	const pulled = new MemoryDir();
	for (const [n, x] of user.files) pulled.files.set(n, durable.has(n) ? x : new Uint8Array(x.length));
	const back = await restore(pulled);
	assert.deepEqual([back.index.about, same(await all(back.d), ga.flat)], ["A", true]);
	user.now += 100_000;
	assert.equal((await updateCopy(user, b, { about: "B3", ...o })).left, false);
	assert.deepEqual((await copiesIn(user)).map((x) => x.disk.id), [b.super.id, b.super.id]);
	const mark = [...durable.keys()].find((n) => n.startsWith("ckpt"))!.split("-")[1]!;
	assert.ok(![...user.files.keys()].some((n) => n.includes(mark)), "no file of the other disk is left");
	await assert.rejects(updateCopy(user, a, { about: "A again" }), { name: "OtherCopyError" });
});

test("one index cannot be read for a moment: nothing is removed, and its state still opens", async (t) => {
	const { d } = await make(), user = new TimedDir(), g = guest(random(20)), states: Uint8Array[] = [];
	t.mock.method(Date, "now", () => user.now);
	for (let i = 0; i < 3; i++) {
		await g.work(d, 40);
		user.now += 100_000;
		await updateCopy(user, d, { about: i });
		states.push(g.flat.slice());
	}
	await g.work(d, 40);
	user.now += 100_000;
	const list = user.list.bind(user), size = user.size.bind(user), old = (await copiesIn(user))[0]!;
	// Only during the clean-up.
	user.list = async () => {
		const x = await list();
		user.size = async (n) => { if (n.startsWith("index")) { user.size = size; throw Object.assign(new Error("busy"), { name: "NotReadableError" }); } return size(n); };
		return x;
	};
	await updateCopy(user, d, { about: 3 });
	Object.assign(user, { list, size });
	for (const p of old.segments.flatMap((s) => s.pieces)) assert.ok(user.files.has(p.file), p.file);
	// An index of zeros: nobody knows what it named, and the user hears of it.
	const [newest] = await copiesIn(user), name = [...user.files].find(([n, b]) => n.startsWith("index") && new TextDecoder().decode(b).includes(`"seq":${newest!.seq},`))![0];
	user.files.set(name, new Uint8Array(user.files.get(name)!.length));
	const x = await restore(user);
	assert.deepEqual([x.index.about, x.lost, same(await all(x.d), states[2]!)], [2, true, true]);
});

test("a time that the browser does not tell counts as new", async (t) => {
	const { d } = await make(), user = new TimedDir(), g = guest(random(21));
	t.mock.method(Date, "now", () => user.now);
	const time = user.time.bind(user);
	user.time = async (n) => (n.startsWith("index") ? null : time(n));
	await g.work(d, 40);
	await updateCopy(user, d, { about: "first" });
	const flat = g.flat.slice(), first = new Map(user.files);
	for (let i = 0; i < 3; i++) {
		await g.work(d, 10);
		await updateCopy(user, d, { about: i });
	}
	for (const n of [...user.files.keys()]) if (!first.has(n)) user.files.set(n, new Uint8Array(user.files.get(n)!.length));
	assert.ok(same(await all((await restore(user)).d), flat));
});

test("a power cut that loses all work after the update: the next update does not mix the two histories", async () => {
	/** The collector copies what is left of two segments. Only a later checkpoint knows the copies. */
	const collect = (d: SegDisk) => d.keeper.collector.run(d.keeper.collector.pick({ garbageBytes: 0, garbagePart: 0, segmentPart: 0.01, victims: 2 }), async () => {});
	let stepsBack = 0;
	for (let seed = 1; seed <= SEEDS; seed++) {
		const r = random(seed), user = new MemoryDir(), g = guest(r), { dir, d: first } = await make({});
		let d = first;
		for (let i = 0; i < 3; i++) {
			await g.work(d, 60);
			await collect(d);
			await d.keeper.checkpoint();
			d.keeper.secure();
			await g.work(d, 20);
			await collect(d);
			await updateCopy(user, d, { about: null });
			const { id } = d.keeper.ckpt;
			dir.powerCut(() => 0.99);
			d = await open(dir);
			if (d.recovery!.id < id) stepsBack++;
			g.flat.set(await all(d));
			await g.work(d, 30);
			await collect(d);
			await updateCopy(user, d, { about: null });
			assert.ok(same(await all((await restore(user)).d), g.flat), `seed ${seed}, round ${i}`);
		}
	}
	// The update itself makes its checkpoint durable.
	assert.equal(stepsBack, 0);
});
