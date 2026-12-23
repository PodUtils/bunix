// SPDX-License-Identifier: 0BSD
// A copy of a disk in a directory of the user (folder-copy.ts): what an
// update writes, a stop at any call on both sides, damage, and the steps
// back of a disk after a damaged checkpoint.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { copiesIn, stageCopy, updateCopy, type CopyIndex, type UserDir } from "../src/folder-copy.ts";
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
async function restore(user: UserDir): Promise<{ d: SegDisk; index: CopyIndex }> {
	const dir = new ModelDir(), s = await stageCopy(dir.home(), NEW, user);
	await switchDisk(dir.home(), NEW, s.dir);
	// The names and the content are durable: a power cut after the restore changes nothing.
	dir.powerCut(random(1));
	return { d: await open(dir, NEW), index: s.index };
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
				old.files = new Map([...user.files].filter(([n]) => n !== `index-${(index.seq % 2 ? "b" : "a")}.json`));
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
