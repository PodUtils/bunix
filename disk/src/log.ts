// SPDX-License-Identifier: 0BSD
// Store: the log of a disk. It appends records to the head segment through a
// buffer, makes them durable, and keeps the map current. The collector has a
// second head for its copies.

import { isFull, writeFully, type SyncFile } from "./backend.ts";
import { Codec } from "./codec.ts";
import {
	BLOCK, CLUSTER, CLUSTER_BLOCKS, DATA, EPOCH, HEADER, LINK, LZ4, MAX_RECORD, RAW, TRIM, UNIT, UNIT_BITS,
	padded, popcount, putRecord,
} from "./format.ts";
import { BlockMap } from "./map.ts";
import type { Segments } from "./segments.ts";
import { seedOf, writeSuper, type Super } from "./super.ts";

/** Bytes in the buffer of the log, of the collector, and of file reads. */
export const LOG_BUF = 1048576, COLD_BUF = 262144, IO_BUF = 524288;
/** Decompressed clusters to keep. Each has spare bytes, because a decompression can write past its end. */
export const CACHE = 8, CACHE_STEP = CLUSTER + UNIT;

/**
 * The epoch is random. A counter is not sufficient: a session that lost its
 * EPOCH record in a power cut leaves records, and the next session must not
 * use the same number, or the two sets of records look like one log.
 */
export const newEpoch = (): number => crypto.getRandomValues(new Uint32Array(1))[0]! || 1;

/** A place that takes records: a segment and a buffer in the codec memory. */
export class Head {
	readonly buf: number;
	readonly cap: number;
	seg = -1;
	file: SyncFile | null = null;
	/** Offset in the segment of the first byte in the buffer. */
	base = 0;
	/** Bytes in the buffer. */
	len = 0;
	/** The segment after this one: its LINK is in the buffer, but the buffer is not in the file. */
	next = -1;
	readonly dirty: Set<number>;

	constructor(buf: number, cap: number, dirty: Set<number>) {
		this.buf = buf;
		this.cap = cap;
		this.dirty = dirty;
	}

	get pos(): number {
		return this.base + this.len;
	}
}

export interface LogStats {
	/** Bytes that the guest wrote, and bytes that went to files. */
	guestBytes: number;
	fileBytes: number;
	/** Of fileBytes: copies of the collector, and checkpoints. */
	copyBytes: number;
	ckptBytes: number;
	fileWrites: number;
	/** Calls of flush() on a file. */
	fileFlushes: number;
	records: number;
	trims: number;
	checkpoints: number;
	reclaimed: number;
}

export class Store {
	readonly retained = new Map<number, import("./retained.ts").RetainedMap>();

	retains(seg: number): boolean {
		for (const map of this.retained.values()) if (map.segments.has(seg)) return true;
		return false;
	}

	readonly segs: Segments;
	readonly c: Codec;
	readonly segBytes: number;
	readonly seed: number;
	readonly map: BlockMap;
	readonly log: Head;
	readonly cold: Head;
	/** Buffers in the codec memory: one cluster to write, file reads, one decompressed cluster, the cache. */
	readonly inBuf: number;
	readonly io: number;
	readonly out: number;
	readonly cache: number;
	super: Super;
	readonly superFile: SyncFile;
	/** Number of the next record, and the epoch of this session. */
	seq = 1;
	epoch = 1;
	/** The epoch before this session, until the log has a record of this session; else -1. */
	epochBefore = -1;
	/**
	 * A random number for a history without a step back. It stays as long as
	 * both checkpoints are correct at each start. A copy of the files (folder-copy.ts)
	 * compares it: after a step back, a segment can get other bytes.
	 */
	line = newEpoch();
	/** Bytes in the log since the newest checkpoint. */
	sinceCkpt = 0;
	/** The newest flush on a different thread, until it is complete. */
	#later: Promise<unknown> | null = null;
	/** A flush failed. The host can say that the next one is good, but the data is perhaps lost: no flush completes again. */
	#lost: unknown = null;
	readonly stats: LogStats = { guestBytes: 0, fileBytes: 0, copyBytes: 0, ckptBytes: 0, fileWrites: 0, fileFlushes: 0, records: 0, trims: 0, checkpoints: 0, reclaimed: 0 };

	constructor(segs: Segments, c: Codec, sup: Super, superFile: SyncFile) {
		this.segs = segs;
		this.c = c;
		this.super = sup;
		this.superFile = superFile;
		this.segBytes = sup.segment;
		this.seed = seedOf(sup.uid);
		const [logBuf, coldBuf, inBuf, io, out, cache] = c.buffers as [number, number, number, number, number, number];
		this.log = new Head(logBuf, LOG_BUF, segs.dirty);
		this.cold = new Head(coldBuf, COLD_BUF, segs.coldDirty);
		this.inBuf = inBuf;
		this.io = io;
		this.out = out;
		this.cache = cache;
		this.map = new BlockMap(Math.ceil(sup.size / CLUSTER), segs.onLive);
	}

	static codec(): Codec {
		return new Codec([LOG_BUF + MAX_RECORD, COLD_BUF + MAX_RECORD, CLUSTER, IO_BUF + MAX_RECORD, CLUSTER, CACHE * CACHE_STEP]);
	}

	// --- heads -----------------------------------------------------------------

	/** Write the buffer of a head to its file. It throws QuotaExceededError when the host is full; then a later call tries again. */
	drain(h: Head): void {
		if (!h.len) return;
		h.dirty.add(h.seg);
		writeFully(h.file!, this.c.u8.subarray(h.buf, h.buf + h.len), h.base);
		this.stats.fileWrites++;
		this.stats.fileBytes += h.len;
		if (h === this.cold) this.stats.copyBytes += h.len;
		h.base += h.len;
		h.len = 0;
		this.segs.used[h.seg] = h.base;
	}

	/**
	 * Make room for n bytes at a head. True: append now. A promise: wait, then
	 * call again. Each segment keeps room for a LINK record at its end.
	 */
	reserve(h: Head, n: number): true | Promise<void> {
		if (h.next >= 0) this.#advance(h);
		if (h.seg < 0 || h.pos + n + UNIT > this.segBytes) {
			const next = this.segs.take();
			if (next === undefined) return this.segs.prepare();
			if (h === this.log && h.seg >= 0) this.#emitFirst(LINK, next);
			h.next = next;
			this.#advance(h);
		}
		if (h.len + n > h.cap) this.drain(h);
		return true;
	}

	/** Go to the next segment, after all of this one is in its file. */
	#advance(h: Head): void {
		this.drain(h);
		if (h.seg >= 0) this.segs.release(h.seg);
		this.setHead(h, h.next, 0);
		h.next = -1;
	}

	/** At the end of a session: cut off the empty end of the heads. Not necessary for the next session. */
	async shorten(): Promise<void> {
		for (const h of [this.log, this.cold]) {
			if (!h.file || h.len) continue;
			await h.file.settle?.();
			h.file.truncate(h.base);
		}
	}

	/**
	 * Continue at byte `at` of a segment that the caller holds. The segment
	 * gets its full length now. Then its length does not change with each
	 * write, so a flush has less to do, and a browser counts its space once
	 * (it counts a growing file two times if two handles have it open). A full
	 * host does not permit it: then the file grows.
	 */
	setHead(h: Head, seg: number, at: number): void {
		h.seg = seg;
		h.file = seg < 0 ? null : this.segs.get(seg)!;
		h.base = at;
		h.len = 0;
		try {
			h.file?.truncate(this.segBytes);
		} catch (e) {
			if (!isFull(e)) throw e;
		}
	}

	/** reserve() for the log. The first record of a session is an EPOCH or a LINK, which has the epoch before it. */
	reserveLog(n: number): true | Promise<void> {
		const r = this.reserve(this.log, n + UNIT);
		if (r === true && this.epochBefore >= 0) this.#emitFirst(EPOCH, 0);
		return r;
	}

	/** Append a LINK or an EPOCH: a record that can start a session. */
	#emitFirst(type: number, arg: number): void {
		const before = this.epochBefore < 0 ? this.epoch : this.epochBefore;
		this.epochBefore = -1;
		this.#emit(type, before, arg);
	}

	/** Append a record without a payload to the log; there is room for it. */
	#emit(type: number, where: number, arg: number): void {
		const h = this.log;
		h.len += putRecord(this.c, h.buf + h.len, { type, codec: RAW, epoch: this.epoch, seq: this.seq++, mask: 0, length: 0, where, arg }, this.seed);
		this.sinceCkpt += UNIT;
	}

	// --- records ---------------------------------------------------------------

	/** `count` blocks from block `first` become empty. After reserveLog(UNIT). */
	trim(first: number, count: number): void {
		this.#emit(TRIM, first, count);
		this.stats.trims++;
		this.applyTrim(first, count);
	}

	/** Remove a range of blocks from the map. */
	applyTrim(first: number, count: number): void {
		const end = first + count, map = this.map;
		for (let c = map.next(Math.floor(first / CLUSTER_BLOCKS)); c >= 0 && c * CLUSTER_BLOCKS < end; c = map.next(c + 1)) {
			const b = c * CLUSTER_BLOCKS, lo = Math.max(0, first - b), hi = Math.min(CLUSTER_BLOCKS, end - b);
			map.clear(c, (1 << hi) - (1 << lo));
		}
	}

	/**
	 * Append the blocks of `mask` of cluster c to a head. Their data is in
	 * inBuf, without gaps. After a reserve for a record of this size.
	 */
	data(h: Head, c: number, mask: number, zero: number, seq: number): void {
		const n = popcount(mask) * BLOCK, p = h.buf + h.len, codec = this.c;
		// A record that saves less than one block in 16 is not worth a decompression.
		let length = codec.compress(this.inBuf, n, p + HEADER, n - (n >> 4)), kind = LZ4;
		if (!length) {
			codec.u8.copyWithin(p + HEADER, this.inBuf, this.inBuf + n);
			length = n;
			kind = RAW;
		}
		const size = putRecord(codec, p, { type: DATA, codec: kind, epoch: this.epoch, seq, mask, length, where: c, arg: zero }, this.seed);
		this.place(h, c, mask, zero, size);
	}

	/** The record of `size` bytes at the end of the buffer is complete: put it into the map. */
	place(h: Head, c: number, mask: number, zero: number, size: number): void {
		const loc = (h.seg << UNIT_BITS | h.pos / UNIT) >>> 0;
		h.len += size;
		this.segs.total[h.seg] = this.segs.total[h.seg]! + popcount(mask);
		if (zero) this.map.clear(c, zero);
		this.map.set(c, mask, loc, size / UNIT);
		this.stats.records++;
		if (h === this.log) this.sinceCkpt += size;
	}

	/** Write one cluster (or a part) from inBuf to the log. After reserveLog(MAX_RECORD). */
	write(c: number, mask: number): void {
		const blocks = popcount(mask), zeros = this.c.zeros(this.inBuf, blocks);
		if (!zeros) {
			this.data(this.log, c, mask, 0, this.seq++);
			return;
		}
		// Zero blocks need no data: the record says that they are empty.
		let keep = 0, empty = 0, at = this.inBuf;
		for (let b = 0, i = 0; b < CLUSTER_BLOCKS; b++) {
			if (!(mask >> b & 1)) continue;
			if (zeros >> i & 1) empty |= 1 << b;
			else {
				const from = this.inBuf + i * BLOCK;
				if (from !== at) this.c.u8.copyWithin(at, from, from + BLOCK);
				at += BLOCK;
				keep |= 1 << b;
			}
			i++;
		}
		if (keep) this.data(this.log, c, keep, empty, this.seq++);
		else if (this.map.has(c)) {
			const lo = 31 - Math.clz32(empty & -empty);
			this.trim(c * CLUSTER_BLOCKS + lo, 32 - Math.clz32(empty) - lo);
		}
	}

	// --- durability --------------------------------------------------------------

	/** Everything appended to the log before this call survives a power cut after it. */
	flushLog(): void {
		this.drain(this.log);
		// A flush on a different thread is perhaps not complete: do these files again.
		for (const s of this.segs.flushing.keys()) if (this.segs.get(s)) this.segs.dirty.add(s);
		this.#flush(this.segs.dirty);
	}

	/** The same without a wait for the medium on this thread. The result is null if it is already complete. */
	flushLogLater(): Promise<unknown> | null {
		this.drain(this.log);
		const waits = this.#flushLater(this.segs.dirty);
		// The writes of a flush before this one are also before this one.
		if (this.#later) waits.push(this.#later);
		if (!waits.length) return null;
		const all: Promise<unknown> = this.#later = Promise.all(waits).then(() => { if (this.#later === all) this.#later = null; });
		return all;
	}

	/** Flush the log and the copies on a different thread, so that flushLog() and flushCold() have little to do after it. */
	flushAllLater(): Promise<unknown> | null {
		this.drain(this.cold);
		this.drain(this.log);
		const waits = this.#flushLater(this.segs.coldDirty), log = this.flushLogLater();
		if (log) waits.push(log);
		return waits.length ? Promise.all(waits) : null;
	}

	#flushLater(set: Set<number>): Promise<unknown>[] {
		const { flushing } = this.segs, waits: Promise<unknown>[] = [];
		if (this.#lost) throw this.#lost;
		for (const s of set) {
			const f = this.segs.get(s)!;
			this.stats.fileFlushes++;
			let later: Promise<void> | null;
			try {
				later = f.flushLater ? f.flushLater() : f.flush() ?? null;
			} catch (e) {
				throw this.#fail(e);
			}
			set.delete(s);
			if (!later) continue;
			flushing.set(s, (flushing.get(s) ?? 0) + 1);
			const wait = later.then(() => {
				const n = flushing.get(s)! - 1;
				if (n) flushing.set(s, n);
				else flushing.delete(s);
			}, (e) => { throw this.#fail(e); });
			// The caller can have an error of its own before it waits for this one.
			wait.catch(() => {});
			waits.push(wait);
		}
		return waits;
	}

	/** The same for the copies of the collector. */
	flushCold(): void {
		this.drain(this.cold);
		this.#flush(this.segs.coldDirty);
	}

	#flush(set: Set<number>): void {
		if (this.#lost) throw this.#lost;
		for (const s of set) {
			this.#flushFile(s);
			set.delete(s);
		}
	}

	#flushFile(s: number): void {
		this.stats.fileFlushes++;
		try {
			this.segs.get(s)!.flush();
		} catch (e) {
			throw this.#fail(e);
		}
	}

	#fail(e: unknown): unknown {
		// A full host is not a reason to wait here: the host accepted the data before.
		return this.#lost ??= isFull(e) ? new Error("a flush failed: the host is full", { cause: e }) : e;
	}

	/** Change the superblock and make it durable. After an error, the change is there if one slot has it. */
	writeSuper(change: Partial<Super>): void {
		writeSuper(this.c, this.inBuf, this.superFile, { ...this.super, ...change }, (s) => { this.super = s; });
	}
}
