// SPDX-License-Identifier: 0BSD
// For the tests: reads the disk of a machine that does not run and sends it
// as a pack to the test server, or damages the saved machine on purpose.

import { exportDisk } from "../../disk/src/image.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { opfsFiles } from "../../disk/src/opfs.ts";
import { diskPath } from "../../disk/src/place.ts";
import { opfsDir, openWait, storageRoot } from "../../mem/src/files.ts";
import { BUCKET } from "../src/content.ts";
import { diskPath as pathOf, Machines, ramPath } from "../src/machines.ts";

const scope = globalThis as unknown as { postMessage(m: unknown): void; onmessage: (e: MessageEvent<{ op: string; to: string }>) => void };

/** All files of the bucket, with their paths. */
async function* files(d: FileSystemDirectoryHandle, path = ""): AsyncGenerator<[string, FileSystemFileHandle]> {
	for await (const [n, h] of d as unknown as AsyncIterable<[string, FileSystemHandle]>) {
		if (h.kind === "file") yield [path + n, h as FileSystemFileHandle];
		else yield* files(h as FileSystemDirectoryHandle, `${path}${n}/`);
	}
}
const root = async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle;

/** Remove all machines. */
async function remove(): Promise<void> {
	await (await root()).removeEntry("m", { recursive: true }).catch((e) => { if ((e as Error).name !== "NotFoundError") throw e; });
}

/** Send the files of all machines. The server puts them together in this order. */
async function dump(to: string): Promise<{ name: string; size: number }[]> {
	const list = [];
	for await (const [name, h] of files(await root())) {
		if (!name.startsWith("m/")) continue;
		const f = await h.getFile();
		list.push({ name, size: f.size });
		for (let i = 0; i < f.size; i += 4 << 20) await fetch(to, { method: "POST", body: await f.slice(i, i + (4 << 20)).arrayBuffer() });
	}
	return list;
}

async function fill(from: string): Promise<void> {
	const r = await fetch(from), list = JSON.parse(decodeURIComponent(r.headers.get("list")!)) as { name: string; size: number }[], all = await r.blob();
	let at = 0;
	for (const { name, size } of list) {
		let d = await root();
		const parts = name.split("/");
		for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
		const w = await (await d.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
		await w.write(all.slice(at, at += size));
		await w.close();
	}
}

const machines = new Machines(async () => await storageRoot(BUCKET) as unknown as FileSystemDirectoryHandle);
/** The machine that the page starts next. */
const id = async (): Promise<string | null> => (await machines.list())[0]?.id ?? null;

async function run(op: string, to: string): Promise<unknown> {
	if (op === "disk") {
		const m = await id();
		if (!m) return null;
		const d = await SegDisk.open(opfsFiles((await diskPath(pathOf(m))).dir), { waitMs: 15_000 });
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
		const f = await openWait(await opfsDir(ramPath((await id())!), BUCKET), "snapshot", 15_000), at = Math.floor(f.getSize() / 2), b = new Uint8Array(1);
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
