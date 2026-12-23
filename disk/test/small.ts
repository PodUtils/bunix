// SPDX-License-Identifier: 0BSD
// Many changes of the same block at the same time, in parts of a block, with
// a power cut or a kill between their calls. A guest with sectors of 512
// bytes can send them. All changes of one round have one block in common, so
// they have one order. After a crash the disk has the content after one of
// the changes since the last completed flush. The change after that one can
// be there in part.

import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { random } from "./random.ts";

const BLOCK = 4096, SECTOR = 512, BLOCKS = 32, SECTORS = BLOCKS * 8;

interface Change { at: number; end: number; value: number }

/** The bytes of a sector: its change, its place, and the change again. */
function sectors(at: number, end: number, op: number): Uint8Array {
	const w = new Uint32Array((end - at) * SECTOR / 4).fill(op);
	for (let s = at; s < end; s++) w[(s - at) * SECTOR / 4 + 1] = s;
	return new Uint8Array(w.buffer);
}

/** The change of each sector, 0 for zeros, -1 for other bytes. */
function read(bytes: Uint8Array): Int32Array {
	const w = new Uint32Array(bytes.buffer), out = new Int32Array(SECTORS);
	for (let s = 0; s < SECTORS; s++) {
		const x = w.subarray(s * SECTOR / 4, (s + 1) * SECTOR / 4), op = x[0]!;
		out[s] = x.every((v, i) => v === (i === 1 && op ? s : op)) ? op : -1;
	}
	return out;
}

/** Is `got` the content after one of the changes from `flushed` on? */
function legal(base: Int32Array, list: Change[], flushed: number, got: Int32Array): boolean {
	const now = base.slice();
	for (let p = 0; p <= list.length; p++) {
		const c = list[p];
		// The content after p changes, and the next one can be there in part.
		if (p >= flushed && now.every((v, s) => got[s] === v || !!c && s >= c.at && s < c.end && got[s] === c.value)) return true;
		if (c) now.fill(c.value, c.at, c.end);
	}
	return false;
}

/** The result is the violation, or null, and the number of crashes. */
export async function smallCase(seed: number): Promise<{ error: string | null; crashes: number }> {
	const r = random(seed ^ 0x5bd1e995), pick = (n: number) => Math.floor(r() * n), dir = new ModelDir({ later: r() < 0.5, hard: seed % 2 ? random(seed ^ 0x510e527f) : undefined });
	const opts: DiskOptions = { batch: 4, maxOpen: 4, waitMs: 0 }, isCut = (e: unknown) => e instanceof PowerCut || dir.off;
	let d = await SegDisk.open(dir.mount(), { ...opts, create: true }), base: Int32Array = new Int32Array(SECTORS), op = 0, crashes = 0;
	await d.format({ size: BLOCKS * BLOCK, segment: 128 * 1024 });
	for (let turn = 0; turn < 3; turn++) {
		const list: Change[] = [];
		let done = 0, flushed = 0;
		dir.cutAt = dir.calls + 1 + pick(60);
		const run = async (c: Change, change: () => void | Promise<void>): Promise<void> => {
			const n = list.push(c);
			await change();
			done = Math.max(done, n);
		};
		for (let round = 0; round < 40 && !dir.off; round++) {
			const all: Promise<unknown>[] = [], hot = pick(BLOCKS) * 8;
			let error: unknown = null;
			const go = (p: Promise<void>): void => { all.push(p.catch((e) => { if (!isCut(e)) error = e; })); };
			for (let i = 1 + pick(8); i > 0; i--) {
				// Each range has a sector of the block `hot`.
				const at = Math.max(0, hot + 7 - pick(16)), end = Math.min(SECTORS, Math.max(hot, at) + 1 + pick(8)), k = r();
				if (k < 0.7) {
					const value = ++op, data = sectors(at, end, value), cut = pick(data.length);
					go(run({ at, end, value }, () => d.write(at * SECTOR, [data.subarray(0, cut), data.subarray(cut)])));
				} else if (k < 0.85) go(run({ at, end, value: 0 }, () => d.writeZeroes(at * SECTOR, (end - at) * SECTOR)));
				else go(run({ at: hot, end: hot + 8, value: 0 }, () => d.discard(hot * SECTOR, BLOCK)));
				if (r() < 0.2) await new Promise((f) => setImmediate(f));
				if (r() < 0.2) {
					const covers = done;
					go((async () => { await d.flush(); flushed = Math.max(flushed, covers); })());
				}
			}
			await Promise.all(all);
			if (error) return { error: `small ${seed}: ${(error as Error).stack}`, crashes };
		}
		dir.off = true;
		await new Promise((f) => setImmediate(f));
		crashes++;
		if (r() < 0.7) dir.powerCut(r);
		else dir.kill();
		dir.cutAt = Infinity;
		const bytes = new Uint8Array(BLOCKS * BLOCK);
		try {
			d = await SegDisk.open(dir.mount(), opts);
			await d.read(0, [bytes]);
		} catch (e) {
			return { error: `small ${seed}, turn ${turn}: ${(e as Error).stack}`, crashes };
		}
		const got = read(bytes);
		if (!legal(base, list, flushed, got)) return { error: `small ${seed}, turn ${turn}: the content is not that of one moment after the last flush (${flushed} of ${list.length} changes)`, crashes };
		base = got;
	}
	return { error: null, crashes };
}
