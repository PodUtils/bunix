// SPDX-License-Identifier: 0BSD
// Two stops, one after the other, before a flush: the host has the newest
// state in its cache only, and the next start must not trust it. And a host
// that takes no write at a start.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backend, Home, SyncFile } from "../src/backend.ts";
import type { DiskOptions, SegDisk } from "../src/disk.ts";
import { dropImport, openDisk, stageImport, switchDisk, type DiskSpec } from "../src/home.ts";
import { exportDisk } from "../src/image.ts";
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
