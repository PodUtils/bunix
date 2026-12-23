// SPDX-License-Identifier: 0BSD
// The browser side of the crash tests: open the disk, send what it contains,
// then write until somebody kills this process. Each completed flush goes to
// the test server with a synchronous request before the next guest request.

import { SegDevice } from "../../src/device.ts";
import type { SegDisk } from "../../src/disk.ts";
import { openDisk } from "../../src/home.ts";
import { opfsHome } from "../../src/opfs.ts";
import { diskDir } from "../../src/place.ts";
import { BLOCK, changesIn, dataOf } from "../history.ts";
import { load } from "../load.ts";
import type { Setup } from "./crash.ts";

interface Disk {
	size: number;
	read(off: number, v: Uint8Array[]): unknown;
	write(off: number, v: Uint8Array[]): unknown;
	discard(off: number, n: number): unknown;
	flush(): unknown;
}

const query = location.search;
const post = async (path: string, body: BodyInit = ""): Promise<any> => (await fetch(`/api/${path}${query}`, { method: "POST", body })).json();

/** The disk itself, for its statistics. */
let seg: SegDisk | null = null;

function ack(op: number): void {
	const x = new XMLHttpRequest(), i = seg?.info();
	x.open("POST", `/api/ack${query}&op=${op}&reclaimed=${i?.reclaimed ?? 0}&checkpoints=${i?.checkpoints ?? 0}&pool=${i?.pool ?? 0}`, false);
	x.send();
}

async function open(s: Setup): Promise<Disk> {
	const ref = { machine: "test", disk: s.disk }, { dir } = await diskDir(ref, { create: s.create || s.disk === "opfs", place: s.place });
	if (s.disk === "seglog") {
		const { disk } = await openDisk(opfsHome(dir, { syncNames: s.syncNames, flushWorker: s.flushWorker }), { ...ref, create: s.create, size: s.size, segment: s.segment, batch: s.batch, ckptBytes: s.ckptBytes }, {
			busy: { garbageBytes: 4 * s.segment, garbagePart: 0.2, segmentPart: 0.3, victims: 2 },
			onEvent: (e) => { if (e.type === "error") post("error", String(e.error)); },
		});
		seg = disk;
		return new SegDevice(disk);
	}
	const at = "/unkernel/js";
	const { OpfsDisk } = await import(`${at}/core/opfs-disk.ts`), { opfsDir } = await import(`${at}/web/opfs.ts`);
	const d = await OpfsDisk.open(opfsDir(dir), { name: "test" });
	if (!d.complete) await d.format({ identity: "test", size: s.size });
	return d;
}

async function main(): Promise<void> {
	const s = await post("setup") as Setup, t = performance.now(), d = await open(s), opened = performance.now() - t;
	const blocks = s.size / BLOCK, found = new Uint32Array(blocks * 8), buf = new Uint8Array(1048576);
	for (let at = 0; at < s.size; at += buf.length) {
		const part = buf.subarray(0, Math.min(buf.length, s.size - at));
		for (let i = 0; i < part.length; i += 524288) await d.read(at + i, [part.subarray(i, i + 524288)]);
		found.set(changesIn(part, at / BLOCK), at / 512);
	}
	const go = await post("state", found) as { op: number; seed: number } | null;
	if (!go) return;
	let op = go.op, n = 0;
	await post("ready", String(Math.round(opened)));
	for (const q of load(go.seed, blocks)) {
		const off = q.first * BLOCK, len = q.count * BLOCK;
		if (q.kind === "write") await d.write(off, [dataOf(++op, q.first, q.count)]);
		else if (q.kind === "discard") {
			op++;
			await d.discard(off, len);
		} else if (q.kind === "read") await d.read(off, [new Uint8Array(len)]);
		else {
			const covers = op;
			await d.flush();
			ack(covers);
		}
		// Let the timers of the disk run.
		if (++n % 16 === 0) await new Promise((r) => setTimeout(r));
	}
}

main().catch((e) => post("error", String((e as Error)?.stack ?? e)));
