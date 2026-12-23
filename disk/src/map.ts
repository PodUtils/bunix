// SPDX-License-Identifier: 0BSD
// The map from guest clusters to records, in typed arrays.
//
// Each cluster has a list of references. A reference is the location of a
// record, its size in units, and the mask of the blocks for which that record
// is the newest one. A cluster with one reference keeps it in its table entry
// (8 bytes for 64 KiB of data). More references go into nodes of 12 bytes.
// Tables and nodes are allocated in pages when they are necessary.

import { CLUSTER_BLOCKS, popcount } from "./format.ts";

const PAGE = 1024;
const NODES = 2048;
/** In `len`: the entry has a node number, not a location. */
const LIST = 0x8000;

interface Page {
	/** Location, or the first node. */
	loc: Uint32Array;
	/** Size of the record in units; 0 means that the cluster is empty. */
	len: Uint16Array;
	mask: Uint16Array;
	used: number;
}

/** Called when a location gains or loses live blocks. */
export type OnLive = (loc: number, delta: number) => void;

/** A reference that a lookup gives: valid until the next change of the map. */
export interface Ref {
	loc: number;
	len: number;
	mask: number;
}

export class BlockMap {
	clusters: number;
	#pages: Array<Page | undefined>;
	#onLive: OnLive;
	#nLoc: Uint32Array[] = [];
	#nLen: Uint16Array[] = [];
	#nMask: Uint16Array[] = [];
	#nNext: Uint32Array[] = [];
	/** Head of the list of free nodes. Node 0 is never used. */
	#free = 0;
	#pageCount = 0;
	/** Live blocks in the map. */
	blocks = 0;
	/** References in the map. */
	refs = 0;

	constructor(clusters: number, onLive: OnLive) {
		this.clusters = clusters;
		this.#pages = new Array(Math.ceil(clusters / PAGE)).fill(undefined);
		this.#onLive = onLive;
	}

	/** The disk is larger now. */
	grow(clusters: number): void {
		this.clusters = clusters;
		while (this.#pages.length < Math.ceil(clusters / PAGE)) this.#pages.push(undefined);
	}

	/** Bytes of memory in the tables. */
	get bytes(): number {
		return this.#pageCount * PAGE * 8 + this.#nLoc.length * NODES * 12 + this.#pages.length * 8;
	}

	#node(): number {
		if (!this.#free) {
			const base = this.#nLoc.length * NODES;
			this.#nLoc.push(new Uint32Array(NODES));
			this.#nLen.push(new Uint16Array(NODES));
			this.#nMask.push(new Uint16Array(NODES));
			const next = new Uint32Array(NODES);
			for (let i = 0; i < NODES - 1; i++) next[i] = base + i + 1;
			this.#nNext.push(next);
			this.#free = base || 1;
		}
		const n = this.#free;
		this.#free = this.#nNext[n >> 11]![n & NODES - 1]!;
		return n;
	}

	#release(n: number): void {
		this.#nNext[n >> 11]![n & NODES - 1] = this.#free;
		this.#free = n;
	}

	/** Remove the blocks of `mask` from cluster c. */
	clear(c: number, mask: number): void {
		const pg = this.#pages[c >> 10];
		if (!pg) return;
		const i = c & PAGE - 1, len = pg.len[i]!;
		if (!len) return;
		if (!(len & LIST)) {
			const hit = pg.mask[i]! & mask;
			if (!hit) return;
			this.#drop(pg.loc[i]!, hit);
			if ((pg.mask[i] = pg.mask[i]! & ~mask)) return;
			this.refs--;
			this.#empty(c, pg, i);
			return;
		}
		let prev = 0, count = 0;
		for (let n = pg.loc[i]!; n;) {
			const p = n >> 11, k = n & NODES - 1, next = this.#nNext[p]![k]!, m = this.#nMask[p]!, hit = m[k]! & mask;
			if (hit) {
				this.#drop(this.#nLoc[p]![k]!, hit);
				m[k] = m[k]! & ~mask;
			}
			if (m[k]) {
				prev = n;
				count++;
			} else {
				if (prev) this.#nNext[prev >> 11]![prev & NODES - 1] = next;
				else pg.loc[i] = next;
				this.#release(n);
				this.refs--;
			}
			n = next;
		}
		if (!count) this.#empty(c, pg, i);
		else if (count === 1) {
			const n = pg.loc[i]!, p = n >> 11, k = n & NODES - 1;
			pg.loc[i] = this.#nLoc[p]![k]!;
			pg.len[i] = this.#nLen[p]![k]!;
			pg.mask[i] = this.#nMask[p]![k]!;
			this.#release(n);
		}
	}

	#drop(loc: number, hit: number): void {
		const n = popcount(hit);
		this.blocks -= n;
		this.#onLive(loc, -n);
	}

	#empty(c: number, pg: Page, i: number): void {
		pg.len[i] = 0;
		pg.mask[i] = 0;
		if (--pg.used) return;
		this.#pages[c >> 10] = undefined;
		this.#pageCount--;
	}

	/** The blocks of `mask` in cluster c are now in the record at loc, which has `len` units. */
	set(c: number, mask: number, loc: number, len: number): void {
		this.clear(c, mask);
		const n = popcount(mask);
		this.blocks += n;
		this.refs++;
		this.#onLive(loc, n);
		let pg = this.#pages[c >> 10];
		if (!pg) {
			pg = this.#pages[c >> 10] = { loc: new Uint32Array(PAGE), len: new Uint16Array(PAGE), mask: new Uint16Array(PAGE), used: 0 };
			this.#pageCount++;
		}
		const i = c & PAGE - 1, old = pg.len[i]!;
		if (!old) {
			pg.used++;
			pg.loc[i] = loc;
			pg.len[i] = len;
			pg.mask[i] = mask;
			return;
		}
		let next = pg.loc[i]!;
		if (!(old & LIST)) {
			next = this.#fill(next, old, pg.mask[i]!, 0);
			pg.len[i] = LIST;
			pg.mask[i] = 0;
		}
		pg.loc[i] = this.#fill(loc, len, mask, next);
	}

	#fill(loc: number, len: number, mask: number, next: number): number {
		const n = this.#node(), p = n >> 11, k = n & NODES - 1;
		this.#nLoc[p]![k] = loc;
		this.#nLen[p]![k] = len;
		this.#nMask[p]![k] = mask;
		this.#nNext[p]![k] = next;
		return n;
	}

	/** Put the references of cluster c into out, newest first; the result is their count. */
	lookup(c: number, out: Ref[]): number {
		const pg = this.#pages[c >> 10];
		if (!pg) return 0;
		const i = c & PAGE - 1, len = pg.len[i]!;
		if (!len) return 0;
		if (!(len & LIST)) {
			const r = out[0]!;
			r.loc = pg.loc[i]!;
			r.len = len;
			r.mask = pg.mask[i]!;
			return 1;
		}
		let count = 0;
		for (let n = pg.loc[i]!; n; count++) {
			const p = n >> 11, k = n & NODES - 1, r = out[count]!;
			r.loc = this.#nLoc[p]![k]!;
			r.len = this.#nLen[p]![k]!;
			r.mask = this.#nMask[p]![k]!;
			n = this.#nNext[p]![k]!;
		}
		return count;
	}

	/** Cluster c has data. */
	has(c: number): boolean {
		const pg = this.#pages[c >> 10];
		return !!pg && pg.len[c & PAGE - 1] !== 0;
	}

	/** The first cluster at or after c that has data, or -1. */
	next(c: number): number {
		while (c < this.clusters) {
			const pg = this.#pages[c >> 10];
			if (!pg) {
				c = ((c >> 10) + 1) * PAGE;
				continue;
			}
			for (const end = ((c >> 10) + 1) * PAGE; c < end; c++) if (pg.len[c & PAGE - 1]) return c < this.clusters ? c : -1;
		}
		return -1;
	}
}

/** A list of references for lookup(): a cluster has at most one for each block. */
export const newRefs = (): Ref[] => Array.from({ length: CLUSTER_BLOCKS }, () => ({ loc: 0, len: 0, mask: 0 }));
