// SPDX-License-Identifier: 0BSD
// For the build only: reads a saved machine from the files of the browser and
// sends its parts to the build (make-golden.ts).

import { openDisk } from "../../disk/src/home.ts";
import { exportDisk } from "../../disk/src/image.ts";
import { diskHome } from "../../disk/src/place.ts";
import { Codec } from "../../mem/src/codec.ts";
import { opfsDir } from "../../mem/src/files.ts";
import type { SnapMeta } from "../../mem/src/guard.ts";
import { SnapFile } from "../../mem/src/snapfile.ts";
import { PAGE, type GoldenHead } from "./golden.ts";
import { BUCKET } from "./content.ts";
import { baseOf, diskRef, ramPath, type MachineId } from "./machines.ts";

const PIECE = 8 << 20;
const scope = globalThis as unknown as { postMessage(m: unknown): void; onmessage: (e: MessageEvent<{ codec: ArrayBuffer; to: string; machine: MachineId }>) => void };

async function send(to: string, name: string, body: Uint8Array<ArrayBuffer>): Promise<void> {
	const r = await fetch(`${to}/${name}`, { method: "POST", body });
	if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
}

async function run(codec: ArrayBuffer, to: string, machine: MachineId): Promise<void> {
	const snap = await SnapFile.open(await opfsDir(ramPath(machine), BUCKET), new Codec(codec), 15000);
	const meta = snap.meta<SnapMeta>();
	if (!meta) throw new Error("there is no saved machine");
	const mem = new Uint8Array(meta.memoryBytes);
	await snap.load(mem, 0);
	snap.close();

	const words = new Uint32Array(mem.buffer), runs: number[] = [];
	let pages = 0;
	for (let p = 0; p < mem.length / PAGE; p++) {
		let any = 0;
		for (let i = p * 1024, end = i + 1024; i < end && !any; i++) any = words[i]!;
		if (!any) continue;
		pages++;
		if (runs.length && runs.at(-2)! + runs.at(-1)! === p) runs[runs.length - 1]!++;
		else runs.push(p, 1);
	}
	const ref = diskRef(machine), { disk } = await openDisk(await diskHome(ref), { ...ref, size: 0, waitMs: 15000 });
	const base = baseOf(disk.super.identity);
	if (!base) {
		disk.close();
		throw new Error("the disk has an unknown image or layers");
	}
	const head: GoldenHead = { meta, image: base.image, ...(base.layers.length ? { layers: base.layers } : {}), disk: { bytes: 0 }, memory: { runs: runs.length / 2, pages } };
	const reader = exportDisk(disk, { format: "pack" }).getReader();
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		head.disk.bytes += value.length;
		await send(to, "disk", value);
	}
	await disk.stop();
	await send(to, "memory", new Uint8Array(Uint32Array.from(runs).buffer));
	let piece = new Uint8Array(PIECE), n = 0;
	for (let i = 0; i < runs.length; i += 2) for (let p = runs[i]!; p < runs[i]! + runs[i + 1]!; p++) {
		piece.set(mem.subarray(p * PAGE, (p + 1) * PAGE), n);
		if ((n += PAGE) < PIECE) continue;
		await send(to, "memory", piece);
		piece = new Uint8Array(PIECE);
		n = 0;
	}
	if (n) await send(to, "memory", piece.slice(0, n));
	await send(to, "head", new TextEncoder().encode(JSON.stringify(head)));
}

scope.onmessage = ({ data }) => {
	run(data.codec, data.to, data.machine).then(() => scope.postMessage("ok"), (e) => scope.postMessage(String((e as Error)?.stack ?? e)));
};
