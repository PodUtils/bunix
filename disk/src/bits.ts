// SPDX-License-Identifier: 0BSD
// One bit for each block of a disk, in pages of 4096 bytes. A page exists
// only when it has a bit.

import { CLUSTER_BLOCKS } from "./format.ts";

/** Clusters in a page: each has 16 bits. */
export const PAGE_CLUSTERS = 2048;

export class Bits {
	#pages = new Map<number, Uint16Array<ArrayBuffer>>();
	/** Pages that changed since the owner removed them from this set. */
	readonly dirty = new Set<number>();

	/** The bits of cluster c. */
	get(c: number): number {
		return this.#pages.get(c >>> 11)?.[c & PAGE_CLUSTERS - 1] ?? 0;
	}

	set(c: number, mask: number): void {
		const p = c >>> 11, had = this.get(c);
		if ((had & mask) === mask) return;
		let page = this.#pages.get(p);
		if (!page) this.#pages.set(p, page = new Uint16Array(PAGE_CLUSTERS));
		page[c & PAGE_CLUSTERS - 1] = had | mask;
		this.dirty.add(p);
	}

	/** Remove the bits of cluster c that are not in `mask`. */
	keep(c: number, mask: number): void {
		const page = this.#pages.get(c >>> 11), i = c & PAGE_CLUSTERS - 1;
		if (!page || !(page[i]! & ~mask)) return;
		page[i]! &= mask;
		this.dirty.add(c >>> 11);
	}

	/** Set the bits of a range of blocks. `limit` gives the bits that count in a cluster. */
	range(first: number, end: number, limit: (c: number) => number = () => 0xffff): void {
		for (let c = Math.floor(first / CLUSTER_BLOCKS); c * CLUSTER_BLOCKS < end; c++) this.set(c, maskOf(c, first, end) & limit(c));
	}

	/** The clusters that have a bit, in rising order. */
	*clusters(): Generator<number> {
		for (const p of [...this.#pages.keys()].sort((a, b) => a - b)) {
			const page = this.#pages.get(p)!;
			for (let i = 0; i < PAGE_CLUSTERS; i++) if (page[i]) yield p * PAGE_CLUSTERS + i;
		}
	}

	/** The bytes of page p, for its place on the disk. */
	page(p: number): Uint8Array<ArrayBuffer> {
		return new Uint8Array(this.#pages.get(p)?.buffer ?? new ArrayBuffer(PAGE_CLUSTERS * 2));
	}

	/** Take page p from the disk. */
	load(p: number, bytes: Uint8Array<ArrayBuffer>): void {
		const page = new Uint16Array(bytes.slice().buffer);
		if (page.some((x) => x)) this.#pages.set(p, page);
	}

	copy(): Bits {
		const out = new Bits();
		for (const [p, page] of this.#pages) out.#pages.set(p, page.slice());
		return out;
	}
}

/** The bits of cluster c for the blocks from `first` to before `end`. */
export function maskOf(c: number, first: number, end: number): number {
	const at = c * CLUSTER_BLOCKS, lo = Math.max(0, first - at), hi = Math.min(CLUSTER_BLOCKS, end - at);
	return hi > lo ? (1 << hi) - (1 << lo) : 0;
}
