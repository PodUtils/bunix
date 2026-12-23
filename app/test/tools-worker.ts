// SPDX-License-Identifier: 0BSD
// For the tests: reads the disk of a machine that does not run and sends it
// as a pack to the test server, or damages the saved machine on purpose.

import { exportDisk } from "../../disk/src/image.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskPath, findDisk } from "../../disk/src/place.ts";
import { opfsDir, openWait } from "../../mem/src/files.ts";
import { DIR, DISK_PATH } from "../src/site.ts";

const scope = globalThis as unknown as { postMessage(m: unknown): void; onmessage: (e: MessageEvent<{ op: string; to: string }>) => void };

/** The directories of a machine: its snapshot, and its disk. */
async function places(): Promise<[string, FileSystemDirectoryHandle][]> {
	const at = async (dir: FileSystemDirectoryHandle, path: string) => {
		for (const p of path.split("/")) dir = await dir.getDirectoryHandle(p, { create: true });
		return dir;
	};
	const bucket = await (navigator as unknown as { storageBuckets: { open(n: string): Promise<{ getDirectory(): Promise<FileSystemDirectoryHandle> }> } }).storageBuckets.open("web-disk");
	return [["machine", await at(await navigator.storage.getDirectory(), `${DIR}/machine`)], ["disk", await at(await bucket.getDirectory(), DISK_PATH)]];
}
const entries = (d: FileSystemDirectoryHandle) => d as unknown as AsyncIterable<[string, FileSystemFileHandle]>;

async function remove(): Promise<void> {
	for (const [, d] of await places()) for await (const [n] of entries(d)) await d.removeEntry(n, { recursive: true });
}

async function dump(to: string): Promise<{ place: string; name: string; size: number }[]> {
	const list = [];
	for (const [place, d] of await places()) for await (const [name, h] of entries(d)) {
		const f = await h.getFile();
		list.push({ place, name, size: f.size });
		// One request for each piece: the server puts them together in this order.
		for (let i = 0; i < f.size; i += 4 << 20) await fetch(to, { method: "POST", body: await f.slice(i, i + (4 << 20)).arrayBuffer() });
	}
	return list;
}

async function fill(from: string): Promise<void> {
	const r = await fetch(from), list = JSON.parse(decodeURIComponent(r.headers.get("list")!)) as { place: string; name: string; size: number }[], all = await r.blob();
	const dirs = new Map(await places());
	let at = 0;
	for (const { place, name, size } of list) {
		const w = await (await dirs.get(place)!.getFileHandle(name, { create: true })).createWritable();
		await w.write(all.slice(at, at += size));
		await w.close();
	}
}

async function run(op: string, to: string): Promise<unknown> {
	if (op === "disk") {
		if (!(await findDisk(DISK_PATH))) return null;
		const d = await SegDisk.open(opfsFiles((await diskPath(DISK_PATH)).dir), { waitMs: 15_000 });
		if (!d.complete) return (d.close(), null);
		const s = { gen: d.super.gen, uid: d.super.uid, identity: d.super.identity, ...d.info() };
		const reader = exportDisk(d, { format: "pack" }).getReader();
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value.length) await fetch(to, { method: "POST", body: value });
		}
		await d.stop();
		return s;
	}
	if (op === "damage-snapshot") {
		const f = await openWait(await opfsDir(`${DIR}/machine`), "snapshot", 15_000), at = Math.floor(f.getSize() / 2), b = new Uint8Array(1);
		f.read(b, { at });
		b[0]! ^= 0x40;
		f.write(b, { at });
		f.flush();
		f.close();
		return at;
	}
	if (op === "remove") return remove();
	if (op === "dump") return dump(to);
	if (op === "fill") return fill(new URL("copy", to).href);
	throw new Error(`no operation ${op}`);
}

scope.onmessage = ({ data }) => {
	run(data.op, data.to).then((value) => scope.postMessage({ value }), (e) => scope.postMessage({ error: String((e as Error)?.stack ?? e) }));
};
