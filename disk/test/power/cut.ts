// SPDX-License-Identifier: 0BSD
// T3 and T4: power cuts on a real file system (ext4 on Linux). A session
// writes to a disk whose files are on a device that records all writes. Then
// this program builds the device as a power cut at random points leaves it,
// opens the disk there, and compares its content with each completed flush.
//
//   node disk/test/power/cut.ts --host chrome|node [--runs 4] [--cuts 40] [--jobs 2]
//     [--seconds 8] [--disk seglog|opfs] [--names sync|unsafe] [--seed N] [--dir DIR]
//     [--place bucket|origin] [--used] [--plant flush]
//   --place origin: the disk is in the root of the origin, not in a bucket.
//   --used: an earlier session of the browser already used the origin.
//   --names unsafe: the disk does not make the names of its files durable.
//   --plant flush: with --host node, the host ignores flush(). This run must fail:
//   it shows that the test finds a lost flush.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Backend } from "../../src/backend.ts";
import { SegDevice } from "../../src/device.ts";
import { openDisk } from "../../src/home.ts";
import { nodeFiles, nodeHome } from "../../src/node-files.ts";
import { Case, setupFor, type Setup } from "../browser/crash.ts";
import { Chrome } from "../browser/chrome.ts";
import { serve } from "../browser/server.ts";
import { BLOCK, changesIn, dataOf } from "../history.ts";
import { load } from "../load.ts";
import { random } from "../random.ts";
import { Recorder, WriteLog, clean, withImage, repaired } from "./device.ts";

const { values: v } = parseArgs({ options: {
	host: { type: "string", default: "chrome" }, runs: { type: "string", default: "4" }, cuts: { type: "string", default: "40" }, jobs: { type: "string", default: "2" },
	seconds: { type: "string", default: "8" }, disk: { type: "string", default: "seglog" }, names: { type: "string", default: "sync" },
	seed: { type: "string", default: "1" }, dir: { type: "string" }, plant: { type: "string", default: "" },
	place: { type: "string" }, used: { type: "boolean" },
} });
const basic = setupFor(v.disk!), setup: Setup = { ...basic, syncNames: v.names === "sync", flushWorker: Number(v.seed) % 2 ? "always" : true, place: (v.place ?? basic.place) as Setup["place"] };
const root = v.dir ?? mkdtempSync(join(tmpdir(), "web-disk-power-"));
const cases = new Map<string, Case>();
let usedNow = () => {};
const { server, origin } = await serve((path, query, body) => {
	if (path === "counted") return usedNow();
	const id = query.get("id")!, r = cases.get(id)?.handle(path, query, body);
	marks.get(id)?.(path, query);
	return r;
});
/** What to put into the write log for each message of a session. */
const marks = new Map<string, (path: string, query: URLSearchParams) => void>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = (id: string) => `${origin}/page?worker=test/browser/crash-worker.ts&id=${id}`;

// --- the two hosts ----------------------------------------------------------------

/** Record a session in a browser; its profile is on the device. */
async function recordChrome(rec: Recorder, id: string, seed: number): Promise<void> {
	const c = new Case(setup, seed);
	cases.set(id, c);
	marks.set(id, (path, query) => {
		if (path === "ack") rec.mark(`ack-${query.get("op")}`);
		else if (path === "ready") rec.mark("ack-0");
	});
	if (v.used) {
		const used = new Promise<void>((done) => { usedNow = done; }), first = new Chrome(join(rec.mountPoint, "profile"), `${origin}/page?worker=test/browser/names-worker.ts&place=origin&count=0`);
		await used;
		await first.kill();
	}
	const wait = c.ready(), b = new Chrome(join(rec.mountPoint, "profile"), page(id));
	await wait;
	if (!c.error) await sleep(Number(v.seconds) * 1000);
	marks.delete(id);
	await b.kill();
	if (c.error) throw new Error(c.error);
}

async function checkChrome(mnt: string, id: string, c: Case): Promise<string | null> {
	cases.set(id, c);
	c.made = true;
	const wait = c.ready(), b = new Chrome(join(mnt, "profile"), page(id));
	await wait;
	await b.kill();
	cases.delete(id);
	return c.error;
}

const openNode = async (mnt: string, create: boolean) => {
	const dir = join(mnt, "disk");
	mkdirSync(dir, { recursive: true });
	const home = nodeHome(dir), faults = (be: Backend): Backend => {
		if (!setup.syncNames) be.syncNames = async () => {};
		if (v.plant === "flush") {
			const real = be.open;
			be.open = async (name, create) => Object.assign(await real(name, create), { flush: () => {} });
		}
		return be;
	};
	return openDisk({ ...home, top: faults(home.top), dir: async (name, create) => faults(await home.dir(name, create)) }, { machine: "test", create, size: setup.size, segment: setup.segment, batch: setup.batch, ckptBytes: setup.ckptBytes }, {
		busy: { garbageBytes: 4 * setup.segment, garbagePart: 0.2, segmentPart: 0.3, victims: 2 },
	});
};

/** Record a session on plain files, in this process. */
async function recordNode(rec: Recorder, _id: string, seed: number): Promise<void> {
	const { disk } = await openNode(rec.mountPoint, true), d = new SegDevice(disk), until = Date.now() + Number(v.seconds) * 1000;
	let op = new Case(setup, seed).next().op, n = 0;
	// The name of the directory itself is not the work of the disk.
	await nodeFiles(rec.mountPoint).syncNames();
	rec.mark("ack-0");
	for (const q of load(seed + 1, setup.size / BLOCK)) {
		if (Date.now() > until) break;
		const off = q.first * BLOCK, len = q.count * BLOCK;
		if (q.kind === "write") await d.write(off, [dataOf(++op, q.first, q.count)]);
		else if (q.kind === "discard") {
			op++;
			await d.discard(off, len);
		} else if (q.kind === "flush") {
			await d.flush();
			rec.mark(`ack-${op}`);
		}
		if (++n % 16 === 0) await sleep(0);
	}
	d.close();
}

async function checkNode(mnt: string, _id: string, c: Case): Promise<string | null> {
	const { disk } = await openNode(mnt, false), all = new Uint8Array(setup.size);
	await disk.read(0, [all]);
	disk.close();
	return c.check(changesIn(all));
}

// --- the test ---------------------------------------------------------------------

const [record, check] = v.host === "node" ? [recordNode, checkNode] as const : [recordChrome, checkChrome] as const;
const t = performance.now(), total = { runs: 0, cuts: 0, entries: 0, acks: 0, failed: 0 }, errors: string[] = [];

async function run(n: number): Promise<void> {
	const seed = Number(v.seed) + n * 1000, r = random(seed), dir = join(root, `run-${n}`);
	mkdirSync(dir, { recursive: true });
	clean(dir);
	const rec = new Recorder(dir, `${v.host}-${process.pid}-${n}`, 768 * 1048576);
	try {
		rec.start();
		await record(rec, `record-${n}`, seed);
	} catch (e) {
		console.log(`run ${n}, during the recording:`, e);
		throw e;
	} finally {
		rec.end();
	}
	const log = new WriteLog(dir, rec.bytes);
	const { entries } = log, from = entries.findIndex((e) => e.mark === "ack-0");
	if (from < 0) throw new Error("the session did not start");
	total.runs++;
	total.entries += entries.length;
	total.acks += entries.filter((e) => e.mark).length;
	const cuts = Array.from({ length: Number(v.cuts) }, () => from + Math.floor(r() * (entries.length - from))).sort((a, b) => a - b);
	const image = join(dir, "cut.img");
	mkdirSync(join(dir, "check/mnt"), { recursive: true });
	for (const [k, at] of cuts.entries()) {
		const part = [0, 0.1, 0.5, 0.9, 1][Math.floor(r() * 5)]!;
		log.image(at, image, r, part);
		// The history of the recording: its first session is the one after the format.
		const c = new Case(setup, seed);
		c.next();
		c.acked = Math.max(c.first, Number(log.markBefore(at, "ack-")));
		const bad = await withImage(join(dir, "check"), image, async (mnt) => {
			try {
				return await check(mnt, `check-${n}-${k}`, c);
			} catch (e) {
				return String((e as Error).stack);
			}
		});
		total.cuts++;
		if (!bad) continue;
		total.failed++;
		errors.push(`run ${n} (seed ${seed}), entry ${at} of ${entries.length}, part ${part}, flushed ${c.acked}: ${bad.split("\n").slice(0, 2).join(" ")}`);
	}
	log.close();
	rmSync(dir, { recursive: true, force: true });
}

let next = 0;
await Promise.all(Array.from({ length: Number(v.jobs) }, async () => {
	while (next < Number(v.runs)) await run(next++);
}));
server.close();
server.closeAllConnections();
if (!v.dir) rmSync(root, { recursive: true, force: true });
for (const e of errors.slice(0, 8)) console.log(e);
console.log(JSON.stringify({ host: v.host, disk: v.disk, names: v.names, place: setup.place, used: v.used ?? false, plant: v.plant, ...total, repairedHosts: repaired, seconds: Math.round((performance.now() - t) / 1000) }));
process.exitCode = errors.length ? 1 : 0;
