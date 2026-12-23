// SPDX-License-Identifier: 0BSD
// Reads records and decompresses them, with a small cache of clusters.

import { CorruptDiskError, readFully, type SyncFile } from "./backend.ts";
import { DATA, HEADER, LZ4, RAW, UNIT, UNIT_BITS, checkRecord, getHeader, popcount, type Record } from "./format.ts";
import { CACHE, CACHE_STEP, IO_BUF, type Head, type Store } from "./log.ts";

/** A record as load() found it. */
export interface Loaded {
	/** Address of the decompressed blocks. */
	at: number;
	/** The blocks of the cluster that are there. */
	mask: number;
	/** Address of the record itself, and its header. */
	raw: number;
	head: Record;
}

export class Reader {
	readonly s: Store;
	/** File reads and their bytes, and reads that the cache answered. */
	reads = 0;
	bytes = 0;
	hits = 0;
	/** The I/O buffer has bytes [wAt, wEnd) of segment wSeg. */
	#wSeg = -1;
	#wAt = 0;
	#wEnd = 0;
	#key = new Float64Array(CACHE).fill(-1);
	#mask = new Uint16Array(CACHE);
	#age = new Uint32Array(CACHE);
	#clock = 0;

	constructor(s: Store) {
		this.s = s;
	}

	/** The I/O buffer has other content now. */
	forgetWindow(): void {
		this.#wSeg = -1;
	}

	/** Locations can have new content now. */
	forget(): void {
		this.#wSeg = -1;
		this.#key.fill(-1);
	}

	/** The bytes at (seg, at) are in the buffer of a head: their address, or 0. */
	#buffered(h: Head, seg: number, at: number): number {
		return h.seg === seg && at >= h.base ? h.buf + at - h.base : 0;
	}

	/** The I/O buffer has this record. */
	holds(loc: number, len: number): boolean {
		const at = (loc & (1 << UNIT_BITS) - 1) * UNIT;
		return loc >>> UNIT_BITS === this.#wSeg && at >= this.#wAt && at + len * UNIT <= this.#wEnd;
	}

	/** The blocks of a cluster from the cache: their address, or 0. */
	cached(loc: number): { at: number; mask: number } | null {
		for (let i = 0; i < CACHE; i++) if (this.#key[i] === loc) {
			this.#age[i] = ++this.#clock;
			this.hits++;
			return { at: this.s.cache + i * CACHE_STEP, mask: this.#mask[i]! };
		}
		return null;
	}

	/**
	 * Load the record at loc with `len` units. `ahead` is the count of bytes
	 * to read from the file: more than the record if the caller wants the
	 * records after it too. `keep` puts the cluster into the cache.
	 */
	load(cluster: number, loc: number, len: number, ahead = 0, keep = false): Loaded {
		const { c, segs, seed, io, out, log, cold } = this.s;
		const seg = loc >>> UNIT_BITS, at = (loc & (1 << UNIT_BITS) - 1) * UNIT, size = len * UNIT;
		let p = this.#buffered(log, seg, at) || this.#buffered(cold, seg, at);
		if (!p) {
			if (seg !== this.#wSeg || at < this.#wAt || at + size > this.#wEnd) this.#fill(segs.get(seg)!, seg, at, Math.max(size, Math.min(ahead, IO_BUF)));
			if (at + size > this.#wEnd) throw this.#damaged(cluster, seg, at, "the segment is too short");
			p = io + at - this.#wAt;
		}
		const head = getHeader(c, p);
		if (!head || HEADER + head.length > size || !checkRecord(c, p, head, seed)) throw this.#damaged(cluster, seg, at, "bad checksum");
		if (head.type !== DATA || head.where !== cluster) throw this.#damaged(cluster, seg, at, "it is a different record");
		const n = popcount(head.mask) * 4096;
		let to = out;
		if (keep) {
			let slot = 0;
			for (let i = 1; i < CACHE; i++) if (this.#age[i]! < this.#age[slot]!) slot = i;
			to = this.s.cache + slot * CACHE_STEP;
			this.#key[slot] = -1;
			this.#age[slot] = ++this.#clock;
			this.#mask[slot] = head.mask;
			this.#expand(p, head, to, n, cluster, seg, at);
			this.#key[slot] = loc;
		} else if (head.codec === RAW) to = p + HEADER;
		else this.#expand(p, head, to, n, cluster, seg, at);
		return { at: to, mask: head.mask, raw: p, head };
	}

	#expand(p: number, head: Record, to: number, n: number, cluster: number, seg: number, at: number): void {
		const c = this.s.c;
		if (head.codec === RAW && head.length === n) c.u8.copyWithin(to, p + HEADER, p + HEADER + n);
		else if (head.codec !== LZ4 || !c.decompress(p + HEADER, head.length, to, n)) throw this.#damaged(cluster, seg, at, "bad payload");
	}

	#fill(f: SyncFile, seg: number, at: number, n: number): void {
		const { c, io, log, cold } = this.s;
		this.#wSeg = -1;
		// Behind the base of a head, the file does not have the records yet: they are in its buffer.
		for (const h of [log, cold]) if (h.seg === seg) n = Math.min(n, h.base - at);
		const got = readFully(f, c.u8.subarray(io, io + n), at);
		this.reads++;
		this.bytes += got;
		this.#wSeg = seg;
		this.#wAt = at;
		this.#wEnd = at + got;
	}

	#damaged(cluster: number, seg: number, at: number, why: string): CorruptDiskError {
		return new CorruptDiskError(`cluster ${cluster}: record at segment ${seg}, byte ${at}: ${why}`);
	}
}
