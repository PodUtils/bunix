// SPDX-License-Identifier: 0BSD
// A base in memory and a layer on it, for the tests of layers.

import assert from "node:assert/strict";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { exportDisk } from "../src/image.ts";
import { LayerDisk } from "../src/layer.ts";
import type { Source } from "../src/moment.ts";
import { IndexWriter, PackFile, type Bytes } from "../src/pack-file.ts";
import { BLOCK, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";

export const K = 1024, BLOCKS = 1024, SIZE = BLOCKS * BLOCK, SEGMENT = 192 * K, REF = { machine: "layered" };
/** More of them: SEEDS=1000 node --test ... */
export const SEEDS = Number(process.env.SEEDS ?? 24);
export const OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 6, ckptBytes: 96 * K };

export interface Saved {
	pack: Uint8Array;
	index: Uint8Array;
}

/** A file in memory. `away`: each read fails, as with a drive that is unplugged. */
export class MemoryFile {
	saved: Saved;
	away = false;
	reads = 0;
	constructor(s: Saved) {
		this.saved = s;
	}
	#bytes(b: Uint8Array): Bytes {
		return { size: b.length, read: async (at, n) => {
			await new Promise((r) => setImmediate(r));
			this.reads++;
			if (this.away || b !== this.saved.pack && b !== this.saved.index) throw Object.assign(new Error("the file is gone or changed"), { name: "NotReadableError" });
			return b.slice(at, at + n);
		} };
	}
	open(): Promise<PackFile> {
		return PackFile.open(this.#bytes(this.saved.pack), this.#bytes(this.saved.index));
	}
}

export async function save(d: SegDisk | Source, onPiece?: () => Promise<void>): Promise<Saved> {
	const index = new IndexWriter(), parts: Uint8Array[] = [];
	for await (const p of exportDisk(d, { onRecord: index.add }) as unknown as AsyncIterable<Uint8Array>) {
		parts.push(p);
		await onPiece?.();
	}
	return { pack: new Uint8Array(Buffer.concat(parts)), index: index.bytes() };
}

/** A disk with content, as a file; and that content. */
export async function makeBase(r: () => number): Promise<{ file: MemoryFile; flat: Uint8Array }> {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, create: true }), flat = new Uint8Array(SIZE);
	await d.format({ size: SIZE, segment: SEGMENT, identity: "the image" });
	for (let i = 0; i < 40; i++) {
		const n = 1 + Math.floor(r() * 40), first = Math.floor(r() * (BLOCKS - n)), data = dataOf(1000 + i, first, n);
		await d.write(first * BLOCK, [data]);
		flat.set(data, first * BLOCK);
	}
	return { file: new MemoryFile(await save(d)), flat };
}

export const openLayer = async (dir: ModelDir, file: MemoryFile, o: { create?: boolean; size?: number; onLost?: (e: Error) => void } = {}) =>
	(await LayerDisk.open(dir.home(), { ...REF, create: o.create ?? false, size: o.size ?? 0, segment: SEGMENT }, await file.open(), { ...OPTS, onLost: o.onLost })).disk;

export async function all(d: LayerDisk | SegDisk): Promise<Uint8Array> {
	const b = new Uint8Array(d.size);
	await d.read(0, [b]);
	return b;
}

export const same = (a: Uint8Array, b: Uint8Array, what: string) => {
	for (let at = 0; at < b.length; at += BLOCK) assert.ok(!Buffer.compare(a.subarray(at, at + BLOCK), b.subarray(at, at + BLOCK)), `${what}: block ${at / BLOCK}`);
};
