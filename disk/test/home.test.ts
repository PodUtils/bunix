// SPDX-License-Identifier: 0BSD
// The directory of a disk: a new disk, a restore over an old disk, and a
// removal, with a stop at each call.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DiskInUseError, type Backend, type Home, type SyncFile } from "../src/backend.ts";
import { Codec } from "../src/codec.ts";
import type { DiskOptions, SegDisk } from "../src/disk.ts";
import { dropImport, openDisk, removeDisks, stageImport, switchDisk, type DiskSpec } from "../src/home.ts";
import { exportDisk, importDisk } from "../src/image.ts";
import { checkImage } from "../src/pack.ts";
import { SLOT } from "../src/slots.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { changeSuper, damaged } from "./patch.ts";
import { random } from "./random.ts";

const K = 1024, BLOCKS = 128, REF = { machine: "m" };
const SPEC: DiskSpec = { ...REF, size: BLOCKS * BLOCK, segment: 192 * K };
const OPTS: DiskOptions = { batch: 3, waitMs: 0 }, SMALL = { segment: 192 * K, batch: 3 };

async function contents(d: SegDisk): Promise<string> {
	const all = new Uint8Array(d.size);
	await d.read(0, [all]);
	return Array.from(changesIn(all)).filter((_, i) => i % 8 === 0).join();
}

/** A machine whose disk has the changes from `op` on. */
async function machine(op: number, dir = new ModelDir()): Promise<{ dir: ModelDir; home: Home; disk: SegDisk }> {
	const home = dir.home(), { disk } = await openDisk(home, { ...SPEC, create: true }, OPTS);
	for (let i = 0; i < 20; i++) await disk.write(i * 5 * BLOCK, [dataOf(op + i, i * 5, 5)]);
	await disk.flush();
	return { dir, home, disk };
}

const bytes = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());
const stream = (b: Uint8Array<ArrayBuffer>) => new Blob([b]).stream() as ReadableStream<Uint8Array>;

/** An image, and what is in it. */
async function backup(): Promise<{ image: Uint8Array<ArrayBuffer>; content: string }> {
	const { disk } = await machine(500);
	return { image: await bytes(exportDisk(disk)), content: await contents(disk) };
}

/** Run `step` with a stop at each of its calls, after the same preparation. `check` looks at the result; `done` is false after a stop. */
async function atEachCall<T>(prepare: () => Promise<{ dir: ModelDir } & T>, step: (x: { dir: ModelDir } & T) => Promise<void>, check: (dir: ModelDir, done: boolean, cut: string) => Promise<void>): Promise<number> {
	for (let cut = 1; ; cut++) for (const seed of [0, 1, 2, 3]) {
		const x = await prepare();
		let done = false;
		x.dir.cutAt = x.dir.calls + cut;
		try {
			await step(x);
			done = true;
		} catch (e) {
			assert.ok(e instanceof PowerCut, (e as Error).stack);
		}
		// One of four stops is the end of the browser. The others are power cuts.
		if (seed) x.dir.powerCut(random(cut * 10 + seed));
		else x.dir.kill();
		await check(x.dir, done, `cut ${cut}, seed ${seed}`);
		if (done && seed === 3) return cut;
	}
}

test("a new disk is there completely or not at all", async () => {
	const seen: Record<string, number> = {};
	await atEachCall(async () => ({ dir: new ModelDir() }), async ({ dir }) => {
		const { disk } = await openDisk(dir.home(), { ...SPEC, create: true }, OPTS);
		await disk.write(0, [dataOf(1, 0, 1)]);
		await disk.flush();
	}, async (dir, done, cut) => {
		const got = await openDisk(dir.home(), SPEC, OPTS).then(() => "ok", (e) => `${e.name} ${e.state}`);
		seen[got] = (seen[got] ?? 0) + 1;
		if (done) assert.equal(got, "ok", cut);
		else assert.match(got, /^ok$|^NoDiskError (absent|partial)$/, cut);
		dir.kill();
		// The page asks again for a new machine, and gets a disk that is new.
		const { disk, fresh } = await openDisk(dir.home(), { ...SPEC, create: true }, OPTS);
		assert.equal(fresh, got !== "ok", cut);
		assert.ok(!fresh || !Number((await contents(disk)).split(",")[0]));
	});
	assert.equal(Object.keys(seen).length, 3, JSON.stringify(seen));
});

for (const runs of [true, false]) test(`a restore, the machine ${runs ? "runs" : "is stopped"} during the import: the old disk, or the complete new disk, after a stop at each call`, async () => {
	const { image, content } = await backup(), seen = { old: 0, new: 0 };
	let old = "";
	const calls = await atEachCall(async () => {
		const m = await machine(1);
		old = await contents(m.disk);
		if (!runs) await m.disk.stop();
		return m;
	}, async ({ home, disk }) => {
		const s = await stageImport(home, REF, stream(image), SMALL);
		if (runs) await disk.stop();
		await switchDisk(home, REF, s.dir, 0);
	}, async (dir, done, cut) => {
		const home = dir.home(), { disk } = await openDisk(home, SPEC, OPTS), got = await contents(disk);
		assert.ok(got === content || !done && got === old, `${cut}: neither the old disk nor the new one`);
		seen[got === old ? "old" : "new"]++;
		await disk.write(127 * BLOCK, [dataOf(9, 127, 1)]);
		await disk.stop();
		// Only one directory stays, whatever the stop left.
		for (let i = 0; i < 50 && (await home.dirs()).length > 1; i++) await new Promise((r) => setImmediate(r));
		assert.equal((await home.dirs()).length, 1, cut);
	});
	assert.ok(calls > 100 && seen.old > 100 && seen.new > 10, JSON.stringify({ calls, ...seen }));
});

test("a removal: the disk, or no disk, after a stop at each call", async () => {
	const { content } = await backup();
	await atEachCall(async () => {
		const m = await machine(500);
		await m.disk.stop();
		return m;
	}, ({ home }) => removeDisks([{ home, ref: REF }], 0), async (dir, done, cut) => {
		const got = await openDisk(dir.home(), SPEC, OPTS).then(({ disk }) => contents(disk), (e) => e.name);
		assert.ok(got === "NoDiskError" || !done && got === content, `${cut}: ${got}`);
	});
});

test("an import with an error changes nothing", async (t) => {
	const { image } = await backup(), end = image.length;
	const u32 = (at: number) => new DataView(image.buffer).getUint32(at, true), first = 64 + u32(24);
	/** One record with other bytes and a correct hash. */
	const record = (at: number, change: (dv: DataView, b: Uint8Array) => void): Uint8Array<ArrayBuffer> => {
		const b = image.slice(), dv = new DataView(b.buffer, at), c = new Codec([200000]), n = 32 + dv.getUint32(20, true);
		change(dv, b.subarray(at));
		c.u8.set(b.subarray(at, at + n), c.buffers[0]!);
		dv.setUint32(0, c.hash(c.buffers[0]! + 4, n - 4, u32(8)), true);
		return b;
	};
	const join = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p));
	const cases: [string, Uint8Array<ArrayBuffer>, string][] = [
		["empty", new Uint8Array(0), "Error"],
		["a part of the header", image.slice(0, 50), "CorruptDiskError"],
		["no end", image.slice(0, end - 64), "CorruptDiskError"],
		["a part of the end", image.slice(0, end - 1), "CorruptDiskError"],
		["one byte after the end", join(image, new Uint8Array(1)), "CorruptDiskError"],
		["two images", join(image, image), "CorruptDiskError"],
		["a damaged first record", damaged(image, first + 40) as Uint8Array<ArrayBuffer>, "CorruptDiskError"],
		["a damaged last record", damaged(image, end - 30) as Uint8Array<ArrayBuffer>, "CorruptDiskError"],
		["bytes in the padding", damaged(image, end - 1) as Uint8Array<ArrayBuffer>, "CorruptDiskError"],
		["a record two times", join(image.slice(0, end - 64), image.slice(first, first + 64), image.slice(end - 64)), "CorruptDiskError"],
		["an unknown type", record(first, (dv) => dv.setUint8(6, 9)), "UnsupportedDiskError"],
		["an unknown codec", record(first, (dv) => dv.setUint8(7, 7)), "UnsupportedDiskError"],
		["a cluster behind the end of the disk", record(first, (dv) => dv.setUint32(24, 8, true)), "CorruptDiskError"],
		["fewer blocks than data", record(first, (dv) => dv.setUint16(18, 0x7fff, true)), "CorruptDiskError"],
		["no blocks", record(first, (dv) => dv.setUint16(18, 0, true)), "CorruptDiskError"],
		["a wrong count at the end", record(end - 64, (dv) => dv.setUint32(28, 3, true)), "CorruptDiskError"],
	];
	for (const [name, bad, error] of cases) await t.test(name, async () => {
		const { home, disk, dir } = await machine(1), old = await contents(disk), before = dir.dump();
		await assert.rejects(stageImport(home, REF, stream(bad), SMALL), { name: error });
		// The check without a disk says the same, and so does an import that needs the size of a raw image.
		if (error !== "Error") await assert.rejects(checkImage(stream(bad)), { name: error });
		assert.deepEqual(dir.dump(), before, "a file changed or stayed");
		assert.equal(await contents(disk), old);
	});
	assert.equal((await checkImage(stream(image)))!.size, SPEC.size);
	assert.equal(await checkImage(stream(new Uint8Array(10000))), null);
});

test("an import without space for it is an error, and not a wait", async () => {
	const { image } = await backup();
	const { home, disk, dir } = await machine(1), old = await contents(disk), all = dir.bytes;
	let failed = 0;
	for (let more = 0; more < 4 * 192 * K; more += 40 * K) {
		dir.quota = all + more;
		const r = await stageImport(home, REF, stream(image), SMALL).catch((e: Error) => e);
		if (!(r instanceof Error)) {
			await dropImport(home, r.dir);
			break;
		}
		assert.equal(r.name, "QuotaExceededError", r.stack);
		assert.equal(dir.bytes, all, "the import left bytes");
		failed++;
	}
	assert.ok(failed > 3, `${failed} imports failed`);
	assert.equal(await contents(disk), old);
	await disk.stop();
	const again = await openDisk(home, SPEC, OPTS);
	assert.equal(await contents(again.disk), old);
});

test("the reference of a newer program, and a damaged one", async (t) => {
	const { image, content } = await backup(), v2 = { version: 2, text: "version 2" };
	const cases: [string, (b: Uint8Array) => Uint8Array, string | null, string | null][] = [
		["slot 0 is damaged", (b) => damaged(b, 100), null, null],
		["slot 1 is damaged", (b) => damaged(b, SLOT + 100), null, null],
		["both are damaged", (b) => damaged(b, 100, SLOT + 100), "CorruptDiskError", null],
		["version 2", (b) => changeSuper(b, v2, v2), "UnsupportedDiskError", "UnsupportedDiskError"],
		["version 2 in the newer slot only", (b) => changeSuper(b, v2, null), "UnsupportedDiskError", "UnsupportedDiskError"],
		["a feature to refuse", (b) => changeSuper(b, { refuse: 2 }, { refuse: 2 }), "UnsupportedDiskError", "UnsupportedDiskError"],
		["a directory that is not there", (b) => changeSuper(b, { text: `{"dir":"${"ab".repeat(16)}"}` }, null), "CorruptDiskError", null],
		["a path in the place of a directory", (b) => changeSuper(b, { text: '{"dir":".."}' }, null), "CorruptDiskError", null],
	];
	for (const [name, change, open, restore] of cases) await t.test(name, async () => {
		const m = await machine(1);
		await m.disk.stop();
		const s = await stageImport(m.home, REF, stream(image), SMALL), dir = new ModelDir(), files = m.dir.dump();
		dir.load({ ...files, current: change(files.current!) });
		const home = dir.home();
		if (open) {
			await assert.rejects(openDisk(home, { ...SPEC, create: true }, OPTS), { name: open });
			assert.equal(dir.changes, 0);
		} else {
			// Only the import is in the way of the check.
			await (await openDisk(home, SPEC, OPTS)).disk.stop();
			return;
		}
		if (restore) {
			await assert.rejects(switchDisk(home, REF, s.dir, 0), { name: restore });
			assert.equal(await home.top.size("current"), 2 * SLOT);
			assert.deepEqual(dir.dump().current, change(files.current!));
		} else {
			await switchDisk(home, REF, s.dir, 0);
			assert.equal(await contents((await openDisk(home, SPEC, OPTS)).disk), content);
			return;
		}
		// The user can still remove it.
		await removeDisks([{ home, ref: REF }], 0);
		assert.deepEqual(dir.dump(), {});
	});
});

test("only a page that wants a new disk gets one, and only its machine gets it", async () => {
	const dir = new ModelDir(), home = dir.home();
	await assert.rejects(openDisk(home, SPEC, OPTS), { name: "NoDiskError", state: "absent" });
	assert.equal(dir.changes, 0);
	const { disk } = await openDisk(home, { ...SPEC, create: true }, OPTS);
	await disk.write(0, [dataOf(1, 0, 1)]);
	assert.equal(disk.name, "m/main");
	await assert.rejects(openDisk(home, SPEC, OPTS), { name: "DiskInUseError" });
	await assert.rejects(removeDisks([{ home, ref: REF }], 0), { name: "DiskInUseError" });
	await disk.stop();
	dir.changes = 0;
	await assert.rejects(openDisk(home, { ...SPEC, machine: "b", create: true }, OPTS), { name: "WrongMachineError" });
	assert.equal(dir.changes, 0);
	assert.equal((await openDisk(home, { ...SPEC, create: true }, OPTS)).fresh, false);
	for (const machine of ["", "A", "../a", "a/b", "a".repeat(65)]) await assert.rejects(openDisk(home, { ...SPEC, machine }, OPTS), TypeError);
});

test("a new disk with a first content: all of it, or no disk and no files", async () => {
	const { image, content } = await backup(), dir = new ModelDir(), home = dir.home(), spec = { ...SPEC, create: true };
	const make = (b: Uint8Array<ArrayBuffer>) => (d: SegDisk) => importDisk(d, stream(b), { ...SMALL, ...REF });
	await assert.rejects(openDisk(home, spec, { ...OPTS, make: make(image.slice(0, -64)) }), { name: "CorruptDiskError" });
	await assert.rejects(openDisk(home, spec, { ...OPTS, make: async () => {} }), /no format/);
	assert.deepEqual(Object.keys(dir.dump()), ["current"]);
	// A second try in the same call: the page has an empty disk if the copy does not arrive.
	const { disk, fresh } = await openDisk(home, spec, { ...OPTS, make: (d) => make(image.slice(0, -64))(d).catch(() => make(image)(d)) });
	assert.ok(fresh);
	assert.equal(await contents(disk), content);
});

test("a switch and a removal wait for the last handle of an old disk", async () => {
	const { image, content } = await backup(), dir = new ModelDir(), real = dir.home(), { disk } = await openDisk(real, { ...SPEC, create: true }, OPTS);
	await disk.stop();
	let busy = 3;
	const home = { ...real, removeDir: async (d: string) => {
		if (busy-- > 0) throw new DiskInUseError("a worker that ends now has it open");
		return real.removeDir(d);
	} };
	const s = await stageImport(home, REF, stream(image), SMALL);
	await switchDisk(home, REF, s.dir);
	assert.deepEqual(await real.dirs(), [s.dir]);
	assert.equal(await contents((await openDisk(real, SPEC, OPTS)).disk), content);
	dir.kill();
	busy = 3;
	const after = dir.home();
	await removeDisks([{ home: { ...after, removeDir: async (d) => { if (busy-- > 0) throw new DiskInUseError("in use"); return after.removeDir(d); } }, ref: REF }]);
	assert.deepEqual(Object.keys(dir.dump()), []);
});

test("a machine with a disk in use keeps all of its disks", async () => {
	const a = await machine(1), b = await machine(500), refs = [a, b].map(({ home }) => ({ home, ref: REF })), content = await contents(a.disk);
	await a.disk.stop();
	await assert.rejects(removeDisks(refs, 0), { name: "DiskInUseError" });
	const again = await openDisk(a.home, SPEC, OPTS);
	assert.equal(await contents(again.disk), content);
	await again.disk.stop();
	await b.disk.stop();
	await removeDisks(refs, 0);
	assert.deepEqual([a.dir.dump(), b.dir.dump()], [{}, {}]);
});

/** A stop at each call of `step`, then a start, and then a power cut. What the start saw must stay. */
async function stopStartCut(step: (dir: ModelDir) => Promise<void>, prepare: () => Promise<ModelDir>, spec: DiskSpec): Promise<void> {
	for (let cut = 1, done = false; !done; cut++) for (const seed of [1, 2, 3, 4, 5, 6]) {
		const dir = await prepare();
		dir.cutAt = dir.calls + cut;
		await step(dir).then(() => { done = true; }, (e) => assert.ok(e instanceof PowerCut, e.stack));
		dir.kill();
		const { disk } = await openDisk(dir.home(), spec, OPTS), { size } = disk, seen = await contents(disk), top = size / BLOCK - 1;
		await disk.write(top * BLOCK, [dataOf(9, top, 1)]);
		await disk.flush();
		const now = await contents(disk);
		// The removal of the old directory runs now.
		for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
		dir.powerCut(random(cut * 100 + seed));
		const got = await openDisk(dir.home(), { ...spec, size: 0, create: false }, OPTS).then(async ({ disk }) => `${disk.size} ${await contents(disk)}`, (e) => String(e));
		assert.equal(got, `${size} ${now}`, `cut ${cut}, seed ${seed}: the start saw ${size} ${seen}`);
	}
}

test("a stop during a switch, a start, and a power cut: the disk of the start stays", async () => {
	const { image } = await backup();
	let dir = "";
	await stopStartCut((d) => switchDisk(d.home(), REF, dir, 0), async () => {
		const m = await machine(1);
		dir = (await stageImport(m.home, REF, stream(image), SMALL)).dir;
		await m.disk.stop();
		m.dir.kill();
		return m.dir;
	}, SPEC);
});

test("a stop during the first start or a growth, a start, and a power cut: the disk of the start stays", async () => {
	const spec = { ...SPEC, create: true }, larger = { ...spec, size: 2 * SPEC.size };
	await stopStartCut(async (d) => { await openDisk(d.home(), spec, OPTS); }, async () => new ModelDir(), spec);
	await stopStartCut(async (d) => { await openDisk(d.home(), larger, OPTS); }, async () => {
		const m = await machine(1);
		await m.disk.stop();
		m.dir.kill();
		return m.dir;
	}, SPEC);
});

/** The same home, but write number `at` to the file `current` is an error. */
function failing(home: Home, at: number): Home {
	let n = 0;
	const top: Backend = { ...home.top, open: async (name, create) => {
		const f = await home.top.open(name, create);
		return { ...f, write: (b, o) => {
			if (name === "current" && ++n === at) throw Object.assign(new Error("no write"), { name: "UnknownError" });
			return f.write(b, o);
		} } as SyncFile;
	} };
	return { ...home, top };
}

for (const at of [1, 2]) test(`an error at write ${at} of the reference: there is a disk, and nobody can drop it`, async () => {
	const empty = new ModelDir();
	await assert.rejects(openDisk(failing(empty.home(), at), { ...SPEC, create: true }, OPTS), { name: "UnknownError" });
	await (await openDisk(empty.home(), { ...SPEC, create: true }, OPTS)).disk.stop();
	const { image, content } = await backup(), { home, disk } = await machine(1), old = await contents(disk), s = await stageImport(home, REF, stream(image), SMALL);
	await disk.stop();
	await assert.rejects(switchDisk(failing(home, at), REF, s.dir, 0), { name: "UnknownError" });
	await assert.rejects(dropImport(home, s.dir), { name: "DiskInUseError" });
	const again = (await openDisk(home, SPEC, OPTS)).disk;
	assert.equal(await contents(again), at === 1 ? old : content);
	await again.stop();
	// The page asks again, because the answer did not arrive.
	if (at === 2) await switchDisk(home, REF, s.dir);
	// The removal goes on behind the start.
	for (let i = 0; i < 100 && (await home.dirs()).length > 1; i++) await new Promise((r) => setTimeout(r, 1));
	assert.equal((await home.dirs()).length, 1);
});

test("an import can be dropped until a switch takes it", async () => {
	const { image, content } = await backup(), { home, disk } = await machine(1), stage = () => stageImport(home, REF, stream(image), SMALL);
	const a = await stage(), b = await stage();
	await dropImport(home, a.dir);
	await dropImport(home, a.dir);
	assert.equal((await home.dirs()).length, 2);
	await disk.stop();
	await assert.rejects(switchDisk(home, REF, a.dir, 0), { name: "NoDiskError" });
	await switchDisk(home, REF, b.dir, 0);
	await assert.rejects(dropImport(home, b.dir), { name: "DiskInUseError" });
	assert.equal(await contents((await openDisk(home, SPEC, OPTS)).disk), content);
});

test("the removal of an old directory ends before the lock, and leaves later imports", async () => {
	const { image, content } = await backup(), { home, disk } = await machine(1), old = await contents(disk);
	await disk.stop();
	const unused = await stageImport(home, REF, stream(image), SMALL);
	let free = () => {};
	const gate = new Promise<void>((r) => { free = r; }), slow: Home = { ...home, removeDir: async (d) => { await gate; return home.removeDir(d); } };
	const a = (await openDisk(slow, SPEC, OPTS)).disk, later = await stageImport(home, REF, stream(image), SMALL);
	await a.stop();
	await assert.rejects(switchDisk(home, REF, unused.dir, 0), { name: "DiskInUseError" });
	free();
	await assert.rejects(switchDisk(home, REF, unused.dir), { name: "NoDiskError" });
	assert.equal((await home.dirs()).length, 2);
	const b = (await openDisk(home, SPEC, { ...OPTS, waitMs: 1000 })).disk;
	assert.equal(await contents(b), old);
	await b.stop();
	const last = await stageImport(home, REF, stream(image), SMALL);
	await switchDisk(home, REF, last.dir);
	assert.notEqual(last.dir, later.dir);
	assert.equal(await contents((await openDisk(home, SPEC, OPTS)).disk), content);
});

test("a switch does not go over an old disk that it cannot read now", async () => {
	const { image } = await backup(), { dir, home, disk } = await machine(1), s = await stageImport(home, REF, stream(image), SMALL);
	await disk.stop();
	const old = (await home.dirs()).find((d) => d !== s.dir)!, name = `${old}/super`;
	dir.load({ [name]: changeSuper(dir.dump()[name]!, { version: 2, text: "version 2" }, { version: 2, text: "version 2" }) });
	await assert.rejects(switchDisk(home, REF, s.dir, 0), { name: "UnsupportedDiskError" });
	const bad: Home = { ...home, dir: async (n, c) => {
		if (n === old) throw Object.assign(new Error("a read error"), { name: "NotReadableError" });
		return home.dir(n, c);
	} };
	await assert.rejects(switchDisk(bad, REF, s.dir, 0), { name: "NotReadableError" });
	assert.ok((await home.dirs()).includes(old));
	await dropImport(home, s.dir);
});
