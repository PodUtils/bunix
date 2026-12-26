// SPDX-License-Identifier: 0BSD
// Checks of the OPFS back end in a real browser. checks.ts starts them, one
// at a time, by the name in the address.

import { DiskControl, ControlServer, type DiskReport } from "../../src/control.ts";
import type { Backend } from "../../src/backend.ts";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { segName } from "../../src/format.ts";
import { openDisk, removeDisks, stageImport, switchDisk } from "../../src/home.ts";
import { exportDisk, importDisk } from "../../src/image.ts";
import { openFiles, opfsFiles, opfsHome } from "../../src/opfs.ts";
import { diskDir, diskHome, listMachines, removeMachine } from "../../src/place.ts";
import { seglogDisk } from "../../src/unkernel.ts";
import { plantCopy } from "../checkpoint-copy.ts";
import { BLOCK, changesIn, dataOf } from "../history.ts";

const MIB = 1048576;
const post = async (path: string, body: BodyInit = ""): Promise<any> => (await fetch(`/api/${path}${location.search}`, { method: "POST", body })).json();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usage = async () => (await navigator.storage.estimate()).usage!;
/** A directory in the root of the origin. */
const opfsPath = async (name: string) => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
const gc = (globalThis as unknown as { gc?: () => void }).gc;

function must(ok: unknown, why: string): asserts ok {
	if (!ok) throw new Error(why);
}

async function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
	return Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: no result in ${ms} ms`); })]);
}

/** A change number whose data does not compress well, near n. */
function dense(n: number): number {
	let op = n * 1000 + 1;
	while (Math.imul(op, 0x9e3779b1) >= 0) op++;
	return op;
}

async function fresh(name: string, size: number, segment = MIB, o: object = {}): Promise<SegDisk> {
	const d = await SegDisk.open(opfsFiles(await opfsPath(name), { flushWorker: "always" }), { batch: 16, ...o, create: true });
	await d.format({ size, segment });
	return d;
}

async function fill(d: SegDisk, op: number, from: number, to: number): Promise<void> {
	for (let b = from; b < to; b += 16) await d.write(b * BLOCK, [dataOf(op, b, 16)]);
	await d.flush();
}

async function expect(d: SegDisk, op: number, from: number, to: number): Promise<void> {
	const buf = new Uint8Array(16 * BLOCK);
	for (let b = from; b < to; b += 16) {
		await d.read(b * BLOCK, [buf]);
		must(changesIn(buf, b).every((x) => x === op), `block ${b} does not have change ${op}`);
	}
}

/** The host with a list of its slow and failed calls, to explain a failure. */
function watched(be: Backend): { be: Backend; log: string[] } {
	const log: string[] = [], start = performance.now();
	const note = (what: string, t: number, e?: unknown) => {
		const now = performance.now();
		if (e || now - t > 50) log.push(`${Math.round(t - start)} ms: ${what}, ${Math.round(now - t)} ms${e ? `, ${e}` : ""}`);
	};
	const later = async <T>(what: string, p: Promise<T>): Promise<T> => {
		const t = performance.now();
		try {
			const r = await p;
			note(what, t);
			return r;
		} catch (e) {
			note(what, t, e);
			throw e;
		}
	};
	return { log, be: { ...be, syncNames: () => later("syncNames", be.syncNames()), open: async (name, create) => {
		const f = await later(`open ${name}`, be.open(name, create));
		return new Proxy(f, { get: (o, k) => {
			const v = Reflect.get(o, k);
			if (typeof v !== "function") return v;
			return (...a: unknown[]) => {
				const t = performance.now(), what = `${String(k)} ${name}`;
				try {
					const r = v.apply(o, a);
					if (r instanceof Promise) return later(what, r);
					note(what, t);
					return r;
				} catch (e) {
					note(what, t, e);
					throw e;
				}
			};
		} });
	} } };
}

/** Milliseconds until the browser accepts data in a different file, and its last error before that. */
async function hostHasSpace(): Promise<{ ms: number; error: string }> {
	const t = performance.now(), h = await opfsFiles(await opfsPath("probe")).open("probe", true);
	let error = "";
	for (;; await sleep(250)) {
		try {
			if (h.write(new Uint8Array(MIB).fill(1), { at: 0 }) === MIB) break;
			error = "a short write";
		} catch (e) {
			error = String(e);
		}
	}
	h.truncate(0);
	h.close();
	return { ms: Math.round(performance.now() - t), error };
}

const settle = async (d: SegDisk) => { while (await d.maintain(true)); };

const checks: Record<string, () => Promise<unknown>> = {
	/** Chromium never completes an open whose file handle was collected. */
	async "open all files during garbage collection"() {
		must(gc, "start the browser with --js-flags=--expose-gc");
		const n = 512, d = await fresh("gc", 64 * MIB, MIB, { batch: n });
		must(d.store.segs.count === n, `${d.store.segs.count} files`);
		d.close();
		must(openFiles() === 0, `${openFiles()} files stay open`);
		let rounds = 0, stop = false;
		const collect = (async () => {
			while (!stop) {
				gc();
				rounds++;
				await sleep(0);
			}
		})();
		const be = opfsFiles(await opfsPath("gc")), t = performance.now();
		const files = await within(30000, "open", Promise.all(Array.from({ length: n }, (_, i) => be.open(segName(i), false))));
		stop = true;
		await collect;
		must(rounds > 2, `only ${rounds} collections`);
		for (const f of files) f.close();
		be.end?.();
		return { files: n, collections: rounds, ms: Math.round(performance.now() - t) };
	},

	/** The same for each other object that a start uses. Each start has its own thread, because a thread keeps its bucket. */
	async "start the disk during garbage collection"() {
		must(gc, "start the browser with --js-flags=--expose-gc");
		const starts = 40;
		let collections = 0;
		for (let i = 0; i < starts; i++) {
			const w = new Worker("/test/browser/start-worker.ts", { type: "module" });
			collections += await new Promise<number>((done, fail) => {
				w.onmessage = ({ data }) => data.error ? fail(new Error(`start ${i}: ${data.error}`)) : done(data.rounds);
				w.onerror = (e) => fail(new Error(e.message));
			});
			w.terminate();
		}
		return { starts, collections };
	},

	async "a flush runs on the other thread"() {
		const d = await fresh("flush", 16 * MIB);
		await d.write(0, [dataOf(1, 0, 16)]);
		// The first flush of a file is on this thread: its length was not the same before.
		await d.flush();
		await d.write(0, [dataOf(1, 0, 16)]);
		const p = d.flush();
		must(p instanceof Promise, "the flush was on this thread");
		await p;
		await d.write(0, [dataOf(2, 0, 16)]);
		// A second flush, a checkpoint and the end during a flush.
		const a = d.flush(), b = d.flush();
		await d.keeper.checkpoint();
		await Promise.all([a, b]);
		must(d.flush() === undefined, "nothing to flush");
		must(d.store.log.file!.flushLater, "the browser refused the second handle");
		await d.write(0, [dataOf(3, 0, 16)]);
		const last = d.flush() as Promise<void>;
		d.close();
		await last.catch(() => {});
		const again = await SegDisk.open(opfsFiles(await opfsPath("flush")));
		await expect(again, 3, 0, 16);
		again.close();
	},

	async "one owner"() {
		const d = await fresh("owner", 16 * MIB), other = async () => SegDisk.open(opfsFiles(await opfsPath("owner")), { waitMs: 100 });
		const e = await other().then(() => null, (x: Error) => x);
		must(e?.name === "DiskInUseError", `the second open gave ${e}`);
		d.close();
		(await other()).close();
	},

	async "the space goes back to the browser"() {
		const before = await usage(), d = await fresh("space", 256 * MIB, 4 * MIB), empty = await usage();
		// With many flushes: a browser can count the growth of a file for each of its two handles.
		for (let b = 0; b < 64 * MIB / BLOCK; b += 64) await fill(d, dense(1), b, b + 64);
		const full = await usage(), stored = d.info().storedBytes!;
		await d.discard(0, 256 * MIB);
		await d.flush();
		await settle(d);
		await sleep(500);
		const after = await usage();
		await d.stop();
		must(full - empty > 25 * MIB, `usage grew only by ${full - empty}`);
		must(full - empty < stored + 12 * MIB, `usage grew by ${full - empty} for ${stored} bytes`);
		must(after - empty <= 8 * MIB, `usage is ${after - empty} more than for an empty disk`);
		return { emptyMiB: (empty - before) / MIB, fullMiB: (full - before) / MIB, afterMiB: (after - before) / MIB };
	},

	async "export with a stale checkpoint copy"() {
		const d = await fresh("stale-copy", 32 * BLOCK);
		try {
			const injected = await plantCopy(d, "older");
			const reader = exportDisk(d).getReader();
			const first = await reader.read().then(() => "sent data", e => (e as Error).name);
			must(injected(), "the stale read did not run");
			must(first === "CorruptDiskError", first);
			const got = new Uint8Array(BLOCK);
			await d.read(0, [got]);
			must(got.every(x => x === 4), "the source block changed");
			return { error: first, bytesSent: 0, sourceByte: got[0] };
		} finally {
			d.close();
		}
	},

	async "export and import through the page's channel"() {
		const ref = { machine: "export" }, d = await seglogDisk({ kind: "seglog", ...ref, create: true, size: 32 * MIB, segment: MIB }, { index: 0 }), page = new DiskControl(ref);
		const blocks = 8 * MIB / BLOCK, op = dense(3), reports: DiskReport[] = [];
		page.onReport = (r) => reports.push(r);
		await fill(d.disk, op, 0, blocks);
		// Another tab waits for the same disk, and does not answer in the place of this one.
		const other = seglogDisk({ kind: "seglog", ...ref, size: 32 * MIB, waitMs: 1000 }, { index: 1 }).then(() => null, (e) => e.name);
		await sleep(100);
		must((await page.info()).size === 32 * MIB, "info");
		const root = await opfsPath("files");
		const out: Record<string, number> = {};
		for (const format of ["pack", "raw"] as const) {
			const file = await root.getFileHandle(`image.${format}`, { create: true });
			const done = page.export(file, format), { gen } = d.disk.super;
			await fill(d.disk, op, 0, 64);
			const point = await done, image = await file.getFile(), e = await SegDisk.open(opfsFiles(await opfsPath(`import-${format}`)), { create: true });
			// The first write after the point got a new generation: during the export, or now.
			await fill(d.disk, op, 0, 1);
			must(point.id === d.disk.super.id && point.gen >= gen && point.gen < d.disk.super.gen, `the export has the point ${JSON.stringify(point)}`);
			out[format] = image.size;
			await importDisk(e, image.stream(), format === "raw" ? { size: image.size, segment: MIB } : { segment: MIB });
			must(e.super.id !== d.disk.super.id && (format === "raw" || e.super.parent!.gen === point.gen), "the copy has a wrong id or parent");
			await expect(e, op, 0, blocks);
			await expect(e, 0, blocks, 32 * MIB / BLOCK);
			await e.stop();
		}
		must(await other === "DiskInUseError", "a second tab has the disk");
		must(reports.some((r) => r.type === "export" && r.done === r.all), "no report of the progress");
		const missing = await page.export({ kind: "file" } as FileSystemFileHandle).then(() => null, (x: Error) => x);
		must(missing, "an export to nothing did not fail");
		page.close();
		await d.stop();
		return out;
	},

	/** A new disk goes to the bucket. A disk that is in the root of the origin is found there, and it is not hidden by a new one. */
	async "machines have their own disks"() {
		const make = async (machine: string, op: number, place?: "origin") => {
			const at = await diskDir({ machine }, { create: true, place });
			must(at.place === (place ?? "bucket"), `a new disk is in the ${at.place}`);
			const { disk: d, fresh } = await openDisk(opfsHome(at.dir), { machine, size: 4 * MIB, segment: MIB, batch: 4, create: true });
			must(fresh, "the disk is not new");
			await fill(d, op, 0, 64);
			return d;
		};
		const lost = async (machine: string) => must(await diskDir({ machine }).then(() => null, (e) => e.name) === "NoDiskError", `${machine} is there`);
		await lost("a");
		must((await listMachines()).length === 0, "a search made a machine");
		const a = await make("a", 7, "origin"), b = await make("b", 8), c = await make("c", 9);
		await a.stop();
		must((await listMachines()).join() === "a,b,c", `machines: ${await listMachines()}`);
		const again = await diskDir({ machine: "a" });
		must(again.place === "origin", `the old disk is in the ${again.place}`);
		const { disk: e } = await openDisk(opfsHome(again.dir), { machine: "a", size: 0, batch: 4 });
		await expect(e, 7, 0, 64);
		await e.stop();
		// A machine that runs is not removed, and its disk goes on.
		must(await removeMachine("b", 100).then(() => null, (x) => x.name) === "DiskInUseError", "removed a disk in use");
		await expect(b, 8, 0, 64);
		await b.stop();
		await removeMachine("b");
		await removeMachine("a");
		await lost("a");
		await lost("b");
		must((await listMachines()).join() === "c", `machines: ${await listMachines()}`);
		await expect(c, 9, 0, 64);
		await c.stop();
	},

	/** An import while the machine runs, a switch, and the removal of what is left. */
	async "a restored disk takes the place of the old one"() {
		const ref = { machine: "restore" }, spec = { ...ref, size: 4 * MIB, segment: MIB, batch: 4 }, home = await diskHome(ref, { create: true }), { disk: a } = await openDisk(home, { ...spec, create: true });
		await fill(a, 5, 0, 64);
		const image = await new Response(exportDisk(a)).blob();
		await fill(a, 6, 0, 64);
		const s = await stageImport(home, ref, image.stream(), { segment: MIB, batch: 4 });
		must((await home.dirs()).length === 2, "the import is not beside the disk");
		must(await switchDisk(home, ref, s.dir, 100).then(() => null, (e) => e.name) === "DiskInUseError", "a switch under a machine that runs");
		must(await home.removeDir((await home.dirs()).find((n) => n !== s.dir)!).then(() => null, (e) => e.name) === "DiskInUseError", "removed the directory of an open disk");
		await expect(a, 6, 0, 64);
		await a.stop();
		await switchDisk(home, ref, s.dir);
		must((await home.dirs()).join() === s.dir, "the old disk is still there");
		const { disk: b } = await openDisk(home, spec);
		await expect(b, 5, 0, 64);
		// An import that nobody uses goes away at the next start. A damaged one leaves nothing.
		await stageImport(home, ref, image.stream(), { segment: MIB, batch: 4 });
		const bad = await stageImport(home, ref, image.slice(0, image.size - 1).stream(), { segment: MIB, batch: 4 }).then(() => null, (e) => e.name);
		must(bad === "CorruptDiskError", `a part of an image gives ${bad}`);
		must((await home.dirs()).length === 2, "directories after a bad import");
		await b.stop();
		const { disk: c } = await openDisk(home, spec);
		await expect(c, 5, 0, 64);
		for (let i = 0; (await home.dirs()).length > 1; i++, await sleep(20)) must(i < 100, "the unused import stays");
		await c.stop();
		await removeDisks([{ home, ref }]);
		must(!(await home.dirs()).length && !(await home.top.list()).length, "files after a removal");
	},

	/** The runner limits the quota of the origin, or the profile is on a small file system. */
	async "a full host"() {
		const events: string[] = [], server = new ControlServer({ machine: "full" }), w = watched(opfsFiles(await opfsPath("full"))), d = await SegDisk.open(w.be, {
			create: true,
			batch: 16, onEvent: (e) => { events.push(e.type === "space" ? e.state : `${e.error}`); },
		});
		await d.format({ size: 1024 * MIB, segment: 4 * MIB });
		const dev = new SegDevice(d, () => server.close());
		await post("limit", String(await usage() + 60 * MIB));
		const op = dense(5);
		let b = 0, error: unknown = null, end = false;
		const work = (async () => {
			for (; b < 512 * MIB / BLOCK && !end; b += 16) {
				await dev.write(b * BLOCK, [dataOf(op, b, 16)]);
				if (b % 1024 === 0) await dev.flush();
			}
			await dev.flush();
		})().catch((e) => { error = e; });
		for (let i = 0; i < 600 && !events.includes("stalled") && !error; i++) await sleep(50);
		must(!error, `the guest got an error: ${error}`);
		must(events.join() === "low,stalled", `events: ${events}`);
		const { usage: used, quota } = await navigator.storage.estimate(), stalled = { usedMiB: Math.round(used! / MIB), estimatedQuotaMiB: Math.round(quota! / MIB) };
		const at = b;
		await sleep(2500);
		must(!error && b <= at + 16, "the write did not wait");
		await expect(d, op, 0, 256);
		end = true;
		await post("free");
		d.retry();
		// The browser can need time to see the space. The disk must continue when a different file can grow.
		const host = await within(100000, "the browser does not see the space", hostHasSpace()), t = performance.now();
		await within(5000, "the write after the stall", work).catch((e) => {
			throw new Error(`${e.message}; the host had space after ${JSON.stringify(host)}, at the stall ${JSON.stringify(stalled)}; ${JSON.stringify(d.info())}\n${w.log.slice(-40).join("\n")}`);
		});
		const afterHostMs = Math.round(performance.now() - t);
		must(!error, `after the stall: ${error}`);
		await expect(d, op, 0, b);
		await d.flush();
		// The guest deletes half of its data: the disk takes its reserve again.
		await dev.discard(0, b * BLOCK / 2 & -65536);
		await dev.flush();
		for (let i = 0; i < 100 && events.at(-1) !== "ok"; i++) await sleep(100);
		must(events.at(-1) === "ok", `the last events: ${events}`);
		await dev.stop();
		return { stalledAtMiB: at * BLOCK / MIB, ...stalled, host, afterHostMs, events };
	},
};

const name = new URLSearchParams(location.search).get("check")!;
checks[name]!().then((r) => post("pass", JSON.stringify(r ?? {})), (e) => post("fail", String((e as Error)?.stack ?? e)));
