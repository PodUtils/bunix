// SPDX-License-Identifier: 0BSD
// For the tests: reads the disk of a machine that does not run and sends it
// as a pack to the test server, or damages the saved machine on purpose.

import { openDisk } from "../../disk/src/home.ts";
import { exportDisk } from "../../disk/src/image.ts";
import { diskHome } from "../../disk/src/place.ts";
import { opfsDir, openWait, storageRoot } from "../../mem/src/files.ts";
import { FILES } from "../../mem/src/snapfile.ts";
import { BUCKET } from "../src/content.ts";
import { diskRef, Machines, ramPath } from "../src/machines.ts";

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
	await (await root()).removeEntry("machines-2", { recursive: true }).catch((e) => { if ((e as Error).name !== "NotFoundError") throw e; });
}

/** Send the files of all machines. The server puts them together in this order. */
async function dump(to: string): Promise<{ name: string; size: number }[]> {
	const list = [];
	for await (const [name, h] of files(await root())) {
		if (!name.startsWith("machines-2/")) continue;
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
		const ref = diskRef(m), { disk: d } = await openDisk(await diskHome(ref), { ...ref, size: 0, waitMs: 15_000 });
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
		const dir = await opfsDir(ramPath((await id())!), BUCKET), at: number[] = [];
		for (const n of FILES) {
			const f = await openWait(dir, n, 15_000), size = f.getSize(), b = new Uint8Array(1);
			if (size > 65536) {
				at.push(Math.floor(size / 2));
				f.read(b, { at: at.at(-1)! });
				b[0]! ^= 0x40;
				f.write(b, { at: at.at(-1)! });
				f.flush();
			}
			f.close();
		}
		return at;
	}
	if (op === "damage-image") {
		// One wrong byte in each of 40 places of the kept image, over all of it.
		const out: [string, number][] = [];
		for await (const [name] of await (await root()).getDirectoryHandle("images") as unknown as AsyncIterable<[string]>) {
			const f = await openWait(await opfsDir(`images/${name}`, BUCKET), "chunks", 15_000), size = f.getSize(), b = new Uint8Array(1);
			for (let i = 0; i < 40; i++) {
				const at = Math.floor(size / 40 * i) + 12_345;
				if (f.read(b, { at }) !== 1) continue;
				b[0]! ^= 0x10;
				f.write(b, { at });
			}
			f.flush();
			f.close();
			out.push([name.slice(0, 8), size]);
		}
		return out;
	}
	if (op === "remove") return remove();
	if (op === "dump") return dump(to);
	if (op === "fill") return fill(new URL("copy", to).href);
	throw new Error(`no operation ${op}`);
}

scope.onmessage = ({ data }) => {
	run(data.op, data.to).then((value) => scope.postMessage({ value }), (e) => scope.postMessage({ error: String((e as Error)?.stack ?? e) }));
};
