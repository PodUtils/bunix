// SPDX-License-Identifier: 0BSD
// The browser side of replay.ts: it sends the requests of a trace to a disk
// and measures the time of each one.

import { SegDevice } from "../src/device.ts";
import { openDisk } from "../src/home.ts";
import type { SegDisk } from "../src/disk.ts";
import { opfsHome } from "../src/opfs.ts";
import { diskDir } from "../src/place.ts";
import { random } from "../test/random.ts";
import type { Trace } from "./record-trace.ts";

const BLOCK = 4096, WRITE = 0, FLUSH = 1;
/** Bytes of trace data to load at one time; the load is not in the measured time. */
const LOAD = 64 * 1048576;

interface Disk {
	read(off: number, v: Uint8Array[]): unknown;
	write(off: number, v: Uint8Array[]): unknown;
	discard(off: number, n: number): unknown;
	flush(): unknown;
	close(): unknown;
	stop?(): Promise<void>;
}

export interface PhaseResult {
	name: string;
	/** The complete time, and the part of it in which this thread could do nothing else, in ms. */
	ms: number;
	blockedMs: number;
	requests: number;
	mib: number;
	flushes: number;
	flushP50: number;
	flushP99: number;
	flushMax: number;
	/** The longest time of one call before it returned. */
	stopMax: number;
}

const params = new URLSearchParams(location.search), kind = params.get("disk")!, most = Number(params.get("most")) || Infinity;
const post = async (path: string, body: BodyInit = ""): Promise<any> => (await fetch(`/api/${path}${location.search}`, { method: "POST", body })).json();
const at = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]! : 0);
const round = (x: number) => Math.round(x * 100) / 100;

const channel = new MessageChannel();
let wake: (() => void) | null = null;
channel.port1.onmessage = () => wake!();
/** Let the timers and the messages of the disk run, as a guest does when it waits. */
const turn = () => new Promise<void>((r) => {
	wake = r;
	channel.port2.postMessage(0);
});

let seg: SegDisk | null = null;

async function open(size: number): Promise<Disk> {
	const ref = { machine: "bench", disk: kind }, { dir } = await diskDir(ref, { create: true });
	if (kind.startsWith("seglog")) {
		const { disk } = await openDisk(opfsHome(dir, { flushWorker: kind === "seglog-worker" ? "always" : kind !== "seglog-sync" }), { ...ref, size, create: true });
		seg = disk;
		return new SegDevice(disk);
	}
	const js = "/unkernel/js", { OpfsDisk } = await import(`${js}/core/opfs-disk.ts`), { opfsDir } = await import(`${js}/web/opfs.ts`);
	const d = await OpfsDisk.open(opfsDir(dir), { name: "bench" });
	if (!d.complete) await d.format({ identity: "bench", size });
	return d;
}

/** Measures calls to a disk. */
class Phase {
	readonly r: PhaseResult;
	#flushes: number[] = [];
	#since = 0;

	constructor(name: string) {
		this.r = { name, ms: 0, blockedMs: 0, requests: 0, mib: 0, flushes: 0, flushP50: 0, flushP99: 0, flushMax: 0, stopMax: 0 };
	}

	go(): void {
		this.#since = performance.now();
	}

	pause(): void {
		this.r.ms += performance.now() - this.#since;
	}

	async call(fn: () => unknown, bytes: number, flush = false): Promise<void> {
		const t = performance.now(), p = fn(), stop = performance.now() - t;
		if (p instanceof Promise) await p;
		this.r.blockedMs += stop;
		if (stop > this.r.stopMax) this.r.stopMax = stop;
		if (flush) this.#flushes.push(performance.now() - t);
		this.r.mib += bytes / 1048576;
		if (++this.r.requests % 32 === 0) await turn();
	}

	end(): PhaseResult {
		const f = this.#flushes.sort((a, b) => a - b);
		Object.assign(this.r, { flushes: f.length, flushP50: at(f, 0.5), flushP99: at(f, 0.99), flushMax: at(f, 1) });
		for (const [k, v] of Object.entries(this.r)) if (typeof v === "number") (this.r as unknown as Record<string, unknown>)[k] = round(v);
		return this.r;
	}
}

async function main(): Promise<void> {
	const t = await post("trace") as Trace, d = await open(t.size), q = t.requests;
	const live = new Uint8Array(t.size / BLOCK);
	let offset = 0;
	for (const [i, p] of t.phases.entries()) {
		if (p.name === "end") break;
		const phase = new Phase(p.name), last = (t.phases[i + 1]?.at ?? q.length / 3) * 3, end = Math.min(last, (p.at + most) * 3);
		for (let k = p.at * 3; k < end;) {
			let bytes = 0, to = k;
			while (to < end && bytes < LOAD) {
				if (q[to] === WRITE) bytes += q[to + 2]! * BLOCK;
				to += 3;
			}
			const data = bytes ? new Uint8Array(await (await fetch(`/api/data${location.search}&at=${offset}&n=${bytes}`)).arrayBuffer()) : new Uint8Array(0);
			offset += bytes;
			let pos = 0;
			phase.go();
			for (; k < to; k += 3) {
				const block = q[k + 1]!, n = q[k + 2]!, len = n * BLOCK;
				if (q[k] === WRITE) {
					const v = data.subarray(pos, pos += len);
					live.fill(1, block, block + n);
					await phase.call(() => d.write(block * BLOCK, [v]), len);
				} else if (q[k] === FLUSH) await phase.call(() => d.flush(), 0, true);
				else {
					live.fill(0, block, block + n);
					await phase.call(() => d.discard(block * BLOCK, len), 0);
				}
			}
			phase.pause();
		}
		// The data of the requests that this run does not make.
		for (let k = end; k < last; k += 3) if (q[k] === WRITE) offset += q[k + 2]! * BLOCK;
		await post("phase", JSON.stringify({ ...phase.end(), info: seg?.info() }));
		if (p.name === "install") await reads(d, live);
	}
	// Time for the housekeeping, as with a guest that does nothing.
	await new Promise((r) => setTimeout(r, 6000));
	await post("idle", JSON.stringify({ usage: (await navigator.storage.estimate()).usage, info: seg?.info() }));
	await (d.stop ? d.stop() : d.close());
	await post("done");
}

/** Read all blocks with data, in requests as a readahead makes them, and then single blocks at random. */
async function reads(d: Disk, live: Uint8Array): Promise<void> {
	await post("cold");
	const buf = new Uint8Array(131072), all: number[] = [], seq = new Phase("read in order"), one = new Phase("read 4 KiB");
	seq.go();
	for (let b = 0; b < live.length; b++) {
		if (!live[b]) continue;
		let n = 1;
		while (n < 32 && live[b + n]) n++;
		for (let i = 0; i < n; i++) all.push(b + i);
		const from = b;
		await seq.call(() => d.read(from * BLOCK, [buf.subarray(0, n * BLOCK)]), n * BLOCK);
		b += n - 1;
	}
	seq.pause();
	await post("phase", JSON.stringify(seq.end()));
	await post("cold");
	const r = random(1);
	one.go();
	for (let i = 0; i < 4000; i++) {
		const b = all[Math.floor(r() * all.length)]!;
		await one.call(() => d.read(b * BLOCK, [buf.subarray(0, BLOCK)]), BLOCK);
	}
	one.pause();
	await post("phase", JSON.stringify(one.end()));
}

main().catch((e) => post("error", String((e as Error)?.stack ?? e)));
