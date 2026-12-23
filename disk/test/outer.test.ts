// SPDX-License-Identifier: 0BSD
// The parts around a disk, with a stop, an error or a second caller at a
// difficult moment: copies, imports, switches, layers, the flush worker.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as immediate } from "node:timers/promises";
import { ControlServer, DiskControl } from "../src/control.ts";
import { SegDevice } from "../src/device.ts";
import { SegDisk } from "../src/disk.ts";
import { Flusher } from "../src/flusher.ts";
import { updateCopy, type UserDir } from "../src/folder-copy.ts";
import { BLOCK, CLUSTER } from "../src/format.ts";
import { openDisk, stageImport, switchDisk } from "../src/home.ts";
import { exportDisk } from "../src/image.ts";
import { LayerDisk } from "../src/layer.ts";
import { fix, momentOf, type Source } from "../src/moment.ts";
import { IndexWriter, PackFile, type Base } from "../src/pack-file.ts";
import { ModelDir } from "./model.ts";

const ref = { machine: "m" };
const size = 8 * BLOCK;
const spec = { ...ref, size, segment: 192 * 1024 };
const opts = { batch: 3, waitMs: 0 };
const block = (value: number) => new Uint8Array(BLOCK).fill(value);
const stream = (bytes: Uint8Array) => new Blob([Uint8Array.from(bytes)]).stream();

async function machine(dir = new ModelDir()) {
	const home = dir.home();
	const { disk } = await openDisk(home, { ...spec, create: true }, opts);
	return { home, disk, dir };
}

function base(): Base {
	return {
		id: "original",
		head: {
			size, blocks: 1, identity: "",
			point: { id: "1".repeat(32), gen: 1 },
		},
		mask: c => c === 0 ? 1 : 0,
		next: c => c === 0 ? 0 : -1,
		load: async (_c, use) => use(block(1)),
	};
}

async function layer(original = base()) {
	const dir = new ModelDir();
	return (await LayerDisk.open(dir.home(), { ...spec, create: true }, original, opts)).disk;
}

async function indexed(source: Source | SegDisk) {
	const index = new IndexWriter();
	const pack = new Uint8Array(await new Response(exportDisk(source, {
		onRecord: index.add,
	})).arrayBuffer());
	const bytes = (b: Uint8Array) => ({
		size: b.length,
		read: async (at: number, n: number) => b.slice(at, at + n),
	});
	return PackFile.open(bytes(pack), bytes(index.bytes()));
}

test("a first folder backup preserves the user's pre-existing files", async () => {
	const files = new Map<string, Uint8Array>([["ckpt-notes.bin", block(7)]]);
	const dir: UserDir = {
		list: async () => [...files.keys()],
		size: async n => files.get(n)?.length ?? null,
		read: async (n, at, len) => files.get(n)!.slice(at, at + len),
		write: async (n, pieces) => {
			const all: Uint8Array[] = [];
			for await (const p of pieces) all.push(p.slice());
			files.set(n, Buffer.concat(all));
		},
		remove: async n => { files.delete(n); },
	};
	const { disk } = await machine();
	try {
		await updateCopy(dir, disk, { about: null });
		assert.deepEqual(files.get("ckpt-notes.bin"), block(7));
	} finally { disk.close(); }
});

test("staging a short raw disk rejects", async () => {
	const { home, disk } = await machine();
	try {
		await assert.rejects(stageImport(home, ref, stream(block(8)), {
			...opts, size: 2 * BLOCK, segment: spec.segment,
		}));
	} finally { disk.close(); }
});

test("a switch reporting ordinary failure leaves the old disk selected", async () => {
	const { home, disk } = await machine();
	await disk.write(0, [block(1)]);
	await disk.stop();
	const staged = await stageImport(home, ref, stream(block(2)), {
		...opts, size: BLOCK, segment: spec.segment,
	});
	const listingError = { ...home, dirs: async (): Promise<string[]> => {
		throw new Error("listing failed");
	} };
	const committed = await switchDisk(listingError, ref, staged.dir, 0)
		.then(() => true, () => false);
	const opened = (await openDisk(home, spec, opts)).disk;
	try {
		const got = block(0);
		await opened.read(0, [got]);
		assert.deepEqual(got, block(committed ? 2 : 1));
	} finally { opened.close(); }
});

test("a previously captured layer moment reads its original base", async () => {
	const disk = await layer();
	const old = await disk.moment();
	try {
		await disk.write(0, [block(2)]);
		await disk.replaceBase(async src => {
			const next = await indexed(src);
			return { id: next.id, place: async () => next };
		});
		const record = await old.clusters().next();
		assert.equal(record.done, false);
		assert.deepEqual(record.value!.data.slice(0, BLOCK), block(1));
	} finally { old.end(); disk.close(); }
});

test("a successful save cannot finish with the old base selected", async () => {
	const original = base(), disk = await layer(original);
	await disk.write(0, [block(2)]);
	const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
	const flush = disk.top.flush.bind(disk.top);
	let placed = false;
	disk.top.flush = () => {
		const done = flush();
		if (!placed) return done;
		placed = false;
		entered.resolve();
		return Promise.resolve(done).then(() => resume.promise);
	};
	try {
		const save = disk.replaceBase(async src => {
			const next = await indexed(src);
			return { id: next.id, place: async () => { placed = true; return next; } };
		});
		await entered.promise;
		try { disk.attach(original); } catch { /* Rejecting a conflicting attachment is valid. */ }
		resume.resolve();
		await save;
		const got = block(0);
		await disk.read(0, [got]);
		assert.deepEqual(got, block(2));
	} finally { resume.resolve(); disk.close(); }
});

test("startup cleanup leaves an import that was actively filling", async () => {
	const { home, disk } = await machine();
	await disk.stop();
	const filling = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	const removing = Promise.withResolvers<void>(), permit = Promise.withResolvers<void>();
	const removed = Promise.withResolvers<void>();
	const input = new ReadableStream<Uint8Array>({
		async start(c) { c.enqueue(new Uint8Array(CLUSTER)); await finish.promise; c.close(); },
	});
	const stage = stageImport(home, ref, input, {
		...opts, segment: spec.segment, size: CLUSTER, onProgress: () => filling.resolve(),
	});
	await filling.promise;
	const h = { ...home, removeDir: async (n: string) => {
		removing.resolve();
		await permit.promise;
		try { await home.removeDir(n); } finally { removed.resolve(); }
	} };
	const running = (await openDisk(h, spec, opts)).disk;
	try {
		const attempted = await Promise.race([
			removing.promise.then(() => true), immediate().then(() => false),
		]);
		finish.resolve();
		const staged = await stage;
		permit.resolve();
		if (attempted) await removed.promise;
		assert.ok((await home.dirs()).includes(staged.dir));
	} finally { finish.resolve(); permit.resolve(); running.close(); }
});

test("the first block past the guest end is outside the layer", async () => {
	const disk = await layer();
	try {
		await assert.rejects(async () => disk.write(disk.size, [block(3)]), RangeError);
	} finally { disk.close(); }
});

test("a base read for block zero cannot stall an aligned write to block two", async () => {
	const original = base(), entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const disk = await layer({ ...original, load: async (c, use) => {
		entered.resolve();
		await resume.promise;
		await original.load(c, use);
	} });
	const first = disk.write(1, [new Uint8Array([4])]);
	try {
		await entered.promise;
		let done = false;
		const other = Promise.resolve(disk.write(2 * BLOCK, [block(3)])).then(() => { done = true; });
		for (let i = 0; i < 10 && !done; i++) await immediate();
		const independent = done;
		resume.resolve();
		await Promise.all([first, other]);
		assert.ok(independent);
	} finally { resume.resolve(); disk.close(); }
});

test("a save owns its operation before asking for a moment", async () => {
	const disk = await layer(), entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const first = assert.rejects(disk.replaceBase(async () => {
		entered.resolve();
		await resume.promise;
		throw new Error("destination cancelled");
	}));
	try {
		await entered.promise;
		let called = false;
		await assert.rejects(disk.replaceBase(async () => {
			called = true;
			throw new Error("second callback ran");
		}));
		assert.equal(called, false);
	} finally { resume.resolve(); await first; disk.close(); }
});

test("export size belongs to the same seal as its point", async () => {
	const { disk } = await machine();
	const seal = disk.seal.bind(disk);
	disk.seal = () => {
		const point = seal();
		queueMicrotask(() => disk.grow(size + BLOCK));
		return point;
	};
	try {
		const m = await momentOf(disk);
		try { assert.equal(m.size, size); } finally { m.end(); }
	} finally { disk.close(); }
});

test("a queued worker reply after shutdown is harmless", async () => {
	const worker = { postMessage() {}, terminate() {}, onmessage: undefined as any };
	const f = new Flusher(worker as unknown as Worker);
	const result = assert.rejects(f.flush(1, {} as FileSystemFileHandle, () => {}));
	f.end();
	await result;
	assert.doesNotThrow(() => worker.onmessage({ data: { id: 1, error: null } }));
});

test("concurrent initial callers share a single storage bucket open", async () => {
	const { persistDisks } = await import("../src/place.ts");
	const resume = Promise.withResolvers<void>();
	let calls = 0;
	const old = Object.getOwnPropertyDescriptors(navigator);
	const storage = { persist: async () => true };
	const storageBuckets = { open: async () => {
		calls++;
		await resume.promise;
		return { persist: async () => true };
	} };
	try {
		Object.defineProperties(navigator, {
			storage: { configurable: true, value: storage },
			storageBuckets: { configurable: true, value: storageBuckets },
		});
		const both = Promise.all([persistDisks(), persistDisks()]);
		await immediate();
		resume.resolve();
		await both;
		assert.equal(calls, 1);
	} finally {
		resume.resolve();
		for (const key of ["storage", "storageBuckets"]) {
			Reflect.deleteProperty(navigator, key);
			if (old[key]) Object.defineProperty(navigator, key, old[key]!);
		}
	}
});

test("failed snapshot capture releases its collector hold", async () => {
	const { disk } = await machine(), before = disk.keeper.holds;
	try {
		await assert.rejects(fix(disk, () => { throw new Error("checkpoint read failed"); }));
		assert.equal(disk.keeper.holds, before);
	} finally { disk.close(); }
});

test("an indexed export of an all-zero disk opens", async () => {
	const { disk } = await machine();
	try {
		const file = await indexed(disk);
		assert.equal(file.head.size, size);
		assert.equal(file.next(0), -1);
	} finally { disk.close(); }
});

test("the page hears the state of the disk from a new worker, and its questions end with the old one", async () => {
	const page = new DiskControl(ref), heard: unknown[] = [], device = new SegDevice((await machine()).disk), old = new ControlServer(ref);
	const next = () => new Promise<void>((r) => { page.onReport = (x) => { heard.push(x); r(); }; });
	try {
		let wait = next();
		old.attach(device);
		await wait;
		wait = next();
		old.onEvent({ type: "space", state: "stalled" });
		await wait;
		assert.equal((await page.info()).space, "stalled");
		old.close();
		// Nobody answers this one: the server closed before it came. The next close of a server ends it.
		const lost = assert.rejects(page.info(), /closed/), fresh = new ControlServer(ref);
		wait = next();
		fresh.attach(device);
		await wait;
		assert.deepEqual(heard, ["ok", "stalled", "ok"].map((state) => ({ type: "space", state })));
		fresh.close();
		await lost;
	} finally {
		page.close();
		await device.stop();
	}
});
