// SPDX-License-Identifier: 0BSD
// The content of a disk at one moment, for a reader that takes a long time.
// The guest continues to write, and the reader sees nothing of that.

import { CkptRefs } from "./ckpt.ts";
import type { SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, UNIT_BITS, popcount } from "./format.ts";
import type { Cluster } from "./pack.ts";
import type { Point } from "./super.ts";

/** What an export writes. */
export interface Moment {
	point: Point;
	size: number;
	identity: string;
	/** Blocks with data: exactly those that clusters() gives. */
	blocks: number;
	/** The clusters with data, in rising order, each one once. */
	clusters(): AsyncGenerator<Cluster>;
	/** The reader is done, or it stops. Call it once. */
	end(): void;
}

/** Something that has a content: a disk, or a layer over a file of the user (layer.ts). */
export interface Source {
	moment(): Promise<Moment>;
}

/** The place of some blocks of a cluster. */
export interface Part {
	loc: number;
	len: number;
	mask: number;
}

/** The map of a disk at one moment. Its segments keep their content until end(). */
export interface Fixed {
	point: Point;
	size: number;
	identity: string;
	/** Blocks with data in the map. */
	blocks: number;
	/** The clusters with data, in rising order. */
	parts(): Generator<{ c: number; parts: Part[] }>;
	/** Put the blocks of a cluster into `out`, without gaps. The result is their mask. */
	read(c: number, parts: Part[], out: Uint8Array): Promise<number>;
	end(): void;
}

/** Seal the disk and fix its map. `also` runs in the same step: no request of the guest is between them. */
export function fix(d: SegDisk, also: () => void = () => {}): Promise<Fixed> {
	const k = d.keeper;
	// The user can save the disk also when the host is full.
	return k.urgent(() => {
		const point = d.seal(), { blocks } = k.store.map, { size, identity } = d.super;
		k.checkpointNow();
		// Compressed and in memory: later checkpoints write over the file.
		const map = new CkptRefs(k.store, k.files.ckpts[k.ckpt.slot]!, k.ckpt);
		// Not before: until here the collector can make space for this step.
		k.holds++;
		let held = true;
		try {
			also();
		} catch (e) {
			k.holds--;
			throw e;
		}
		return {
			point, size, identity, blocks,
			*parts() {
				let c = -1, parts: Part[] = [];
				for (const r of map.refs()) {
					if (r.c !== c) {
						if (parts.length) yield { c, parts };
						c = r.c;
						parts = [];
					}
					parts.push(r);
				}
				if (parts.length) yield { c, parts };
			},
			read: (c, parts, out) => gather(d, c, parts, out),
			end() {
				if (held) k.holds--;
				held = false;
			},
		};
	});
}

export async function gather(d: SegDisk, c: number, parts: Part[], out: Uint8Array): Promise<number> {
	const { store: s, reader } = d.keeper;
	let mask = 0;
	for (const p of parts) mask |= p.mask;
	for (const p of parts) {
		const seg = p.loc >>> UNIT_BITS, file = s.segs.hold(seg);
		try {
			await file;
			const l = reader.load(c, p.loc, p.len);
			if (p.mask & ~l.mask) throw new Error("the record lacks a saved block");
			for (let b = 0; b < CLUSTER_BLOCKS; b++) if (p.mask >> b & 1) {
				const from = l.at + popcount(l.mask & (1 << b) - 1) * BLOCK;
				out.set(s.c.u8.subarray(from, from + BLOCK), popcount(mask & (1 << b) - 1) * BLOCK);
			}
		} finally {
			s.segs.release(seg);
		}
	}
	return mask;
}

/** The content of a disk now. */
export async function momentOf(d: SegDisk): Promise<Moment> {
	const f = await fix(d), data = new Uint8Array(CLUSTER);
	return {
		point: f.point, size: f.size, identity: f.identity, blocks: f.blocks,
		async *clusters() {
			for (const { c, parts } of f.parts()) {
				const mask = await f.read(c, parts, data);
				yield { c, mask, data: data.subarray(0, popcount(mask) * BLOCK) };
			}
		},
		end: f.end,
	};
}
