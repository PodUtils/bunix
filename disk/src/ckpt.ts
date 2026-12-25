// SPDX-License-Identifier: 0BSD
// Checkpoints: the map and the segment table at one point of the log, in one
// of two files. A new checkpoint goes to the file of the older one, so one
// correct checkpoint is always there.
//
// A file is a header block of 4096 bytes and then chunks. The first 7 words
// of the header are the same in each version of the format: hash of the rest
// of the block, magic, version, features to refuse and to ignore (slots.ts),
// number of the checkpoint, and a part of the uid. The header also has the
// hash of all chunk hashes, so a file with parts of two checkpoints is not
// correct. The chunks hold a stream: 16 bytes for each segment (used, total,
// deadAt, state), then 12 bytes for each reference of the map (cluster,
// location, size in units, mask).

import { CorruptDiskError, readFully, writeFully, type SyncFile } from "./backend.ts";
import type { Codec } from "./codec.ts";
import { CLUSTER, MAX_SLOTS, UNIT_BITS } from "./format.ts";
import { IO_BUF, type Store } from "./log.ts";
import { newRefs } from "./map.ts";
import { MAX_MAPS, RetainedMap } from "./retained.ts";
import { VERSION } from "./slots.ts";

const HEAD = 4096, CHUNK_HEAD = 16;
/** Bytes of the stream in a chunk: a multiple of 16 and of 12. */
const CHUNK = 65520;
export const RETAINED_MAPS = 8;
const MAGIC = 0x4b434c53;
const SLOT_BYTES = 16, REF_BYTES = 12;
/** The state of a free segment whose name is perhaps not durable. The state of a used one is odd. */
const UNSURE = 2;

export interface CkptHead {
	version: number;
	refuse: number;
	id: number;
	epoch: number;
	/** The first record after the checkpoint, and its place. */
	seq: number;
	headSeg: number;
	headAt: number;
	coldSeg: number;
	coldAt: number;
	slots: number;
	refs: number;
	retained: { gen: number; refs: number }[];
	chunks: number;
	chain: number;
	/** Length of the file content. */
	bytes: number;
	/** See Store.line. */
	line: number;
	/** The writer looked at the names of the free segments. The first programs did not, and then any of them can be not durable. */
	names: boolean;
}

/** Collects chunks and writes them with few calls. */
class Writer {
	readonly s: Store;
	readonly f: SyncFile;
	readonly seed: number;
	chunks = 0;
	chain = 0;
	/** Bytes in the staging buffer, bytes in the output buffer, and the file offset of the output buffer. */
	raw = 0;
	out = 0;
	at = HEAD;

	constructor(s: Store, f: SyncFile, id: number) {
		this.s = s;
		this.f = f;
		this.seed = (s.seed ^ id) >>> 0;
	}

	/** Address for the next n bytes of the stream. */
	next(n: number): number {
		if (this.raw + n > CHUNK) this.chunk();
		const p = this.s.inBuf + this.raw;
		this.raw += n;
		return p;
	}

	chunk(): void {
		const { c, inBuf, io } = this.s, n = this.raw;
		if (!n) return;
		if (this.out + CHUNK_HEAD + n > IO_BUF) this.drain();
		const p = io + this.out;
		let length = c.compress(inBuf, n, p + CHUNK_HEAD, n - 1);
		if (!length) {
			c.u8.copyWithin(p + CHUNK_HEAD, inBuf, inBuf + n);
			length = n;
		}
		c.dv.setUint32(p + 4, n, true);
		c.dv.setUint32(p + 8, length, true);
		c.dv.setUint32(p + 12, this.chunks++, true);
		const hash = c.hash(p + 4, CHUNK_HEAD - 4 + length, this.seed);
		c.dv.setUint32(p, hash, true);
		this.chain = mix(this.chain, hash);
		this.out += CHUNK_HEAD + length;
		this.raw = 0;
	}

	drain(): void {
		if (!this.out) return;
		writeFully(this.f, this.s.c.u8.subarray(this.s.io, this.s.io + this.out), this.at);
		this.at += this.out;
		this.out = 0;
	}
}

const mix = (a: number, b: number): number => Math.imul(a ^ b, 0x9e3779b1) + (a >>> 15) >>> 0;

function slotCount({ segs }: Store): number {
	// Without the free segments at the end whose names are perhaps not durable: then each program, also an older one, sees new files at its start.
	let slots = segs.count;
	while (slots && !segs.state[slots - 1] && segs.absent.has(slots - 1)) slots--;
	return slots;
}

/** Write a checkpoint after the log is durable. Verify the body before publishing the header. */
export function writeCkpt(s: Store, f: SyncFile, id: number): number {
	const { c, segs, map } = s, dv = c.dv, w = new Writer(s, f, id), refs = newRefs();
	const slots = slotCount(s);
	for (let i = 0; i < slots; i++) {
		const p = w.next(SLOT_BYTES);
		dv.setUint32(p, segs.used[i]!, true);
		dv.setUint32(p + 4, segs.total[i]!, true);
		dv.setUint32(p + 8, segs.deadAt[i]!, true);
		dv.setUint32(p + 12, segs.state[i] ? segs.born[i]! * 2 + 1 : segs.absent.has(i) ? UNSURE : 0, true);
	}
	for (let k = map.next(0); k >= 0; k = map.next(k + 1)) {
		for (let i = map.lookup(k, refs) - 1; i >= 0; i--) {
			const p = w.next(REF_BYTES), r = refs[i]!;
			dv.setUint32(p, k, true);
			dv.setUint32(p + 4, r.loc, true);
			dv.setUint16(p + 8, r.len, true);
			dv.setUint16(p + 10, r.mask, true);
		}
	}
	// Each retained map follows the live references. The header gives its length.
	if (s.retained.size > MAX_MAPS) throw new Error("too many retained disk points");
	for (const { words } of s.retained.values()) {
		for (let i = 0; i < words.length; i += 3) {
			const q = w.next(REF_BYTES);
			for (let j = 0; j < 3; j++) dv.setUint32(q + 4 * j, words[i + j]!, true);
		}
	}
	w.chunk();
	w.drain();
	const p = s.io;
	c.u8.fill(0, p, p + HEAD);
	const words = [
		0, MAGIC, VERSION, s.retained.size ? RETAINED_MAPS : 0, 0, id, parseInt(s.super.uid.slice(8, 16), 16), s.epoch, s.seq >>> 0, Math.floor(s.seq / 0x100000000),
		s.log.seg, s.log.pos, s.cold.seg, s.cold.pos, slots, map.refs, w.chunks, w.chain, w.at, s.line, 1, s.retained.size,
		...Array.from(s.retained, ([gen, map]) => [gen >>> 0, Math.floor(gen / 2 ** 32), map.words.length / 3]).flat(),
	];
	words.forEach((v, i) => dv.setUint32(p + 4 * i, v, true));
	dv.setUint32(p, c.hash(p + 4, HEAD - 4, s.seed), true);
	if (f.getSize() > w.at + 1048576) f.truncate(w.at);
	const buf = c.u8.subarray(p, p + HEAD);
	const header = buf.slice();
	f.flush();
	s.stats.fileFlushes++;
	const h = parseHead(c, p, s.seed, s.super.uid);
	if (!h || !verifyCkpt(s, f, h, id)) throw new CorruptDiskError("the checkpoint does not match the saved disk maps");
	writeFully(f, header, 0);
	f.flush();
	s.stats.fileFlushes++;
	if (readFully(f, buf, 0) !== HEAD || !header.every((byte, i) => byte === buf[i])) {
		throw new CorruptDiskError("cannot read the saved disk map header");
	}
	s.stats.checkpoints++;
	s.stats.ckptBytes += w.at;
	s.stats.fileBytes += w.at;
	return w.at;
}

/** The header of a checkpoint file, or null if it is not correct. The caller must look at the version. The buffer at `io` is used. */
export function readCkptHead(c: Codec, io: number, f: SyncFile, seed: number, uid: string): CkptHead | null {
	if (readFully(f, c.u8.subarray(io, io + HEAD), 0) !== HEAD) return null;
	return parseHead(c, io, seed, uid);
}

function parseHead(c: Codec, io: number, seed: number, uid: string): CkptHead | null {
	const dv = c.dv, w = (i: number) => dv.getUint32(io + 4 * i, true);
	if (w(1) !== MAGIC || w(6) !== parseInt(uid.slice(8, 16), 16)) return null;
	if (w(0) !== c.hash(io + 4, HEAD - 4, seed)) return null;
	if (w(3) & RETAINED_MAPS && w(21) > MAX_MAPS) return null;
	const retained = Array.from({ length: w(3) & RETAINED_MAPS ? w(21) : 0 }, (_, i) => ({
		gen: w(22 + i * 3) + w(23 + i * 3) * 2 ** 32, refs: w(24 + i * 3),
	}));
	return {
		retained, version: w(2), refuse: w(3), id: w(5), epoch: w(7), seq: w(8) + w(9) * 0x100000000, headSeg: w(10) | 0, headAt: w(11), coldSeg: w(12) | 0, coldAt: w(13),
		slots: w(14), refs: w(15), chunks: w(16), chain: w(17), bytes: w(18), line: w(19), names: w(20) === 1,
	};
}

/** The references of the newest checkpoint, for a reader that takes a long time. It keeps the compressed file in memory. */
export class CkptRefs {
	readonly s: Store;
	readonly #bytes: Uint8Array;
	readonly #head: CkptHead;

	/** Check the private copy before the first byte of the export. */
	constructor(s: Store, f: SyncFile, checkpoint: { size: number; id: number }) {
		this.s = s;
		const bytes = this.#bytes = new Uint8Array(checkpoint.size);
		if (readFully(f, bytes, 0) !== bytes.length) throw new CorruptDiskError("short checkpoint copy");
		s.c.u8.set(bytes.subarray(0, HEAD), s.io);
		const h = parseHead(s.c, s.io, s.seed, s.super.uid);
		const copy = {
			read(buf: Uint8Array, { at }: { at: number }): number {
				const part = bytes.subarray(at, at + buf.length);
				buf.set(part);
				return part.length;
			},
		};
		if (!h || h.bytes !== bytes.length || !verifyCkpt(s, copy, h, checkpoint.id)) {
			throw new CorruptDiskError("the checkpoint copy does not match the saved disk");
		}
		this.#head = h;
	}

	*refs(): Generator<{ c: number; loc: number; len: number; mask: number }> {
		const { c, out, inBuf } = this.s, bytes = this.#bytes, dv = new DataView(bytes.buffer);
		let skip = this.#head.slots * SLOT_BYTES, left = this.#head.refs;
		for (let at = HEAD; left && at < bytes.length;) {
			const n = dv.getUint32(at + 4, true), length = dv.getUint32(at + 8, true), body = at + CHUNK_HEAD;
			let raw = bytes.subarray(body, body + length);
			if (length !== n) {
				c.u8.set(raw, inBuf);
				if (!c.decompress(inBuf, length, out, n)) throw new Error("the checkpoint in memory is damaged");
				raw = c.u8.slice(out, out + n);
			}
			const v = new DataView(raw.buffer, raw.byteOffset, n);
			let q = Math.min(skip, n);
			skip -= q;
			for (; q < n && left > 0; q += REF_BYTES, left--) yield { c: v.getUint32(q, true), loc: v.getUint32(q + 4, true), len: v.getUint16(q + 8, true), mask: v.getUint16(q + 10, true) };
			at = body + length;
		}
	}
}

/**
 * Load the segment table and the map of a checkpoint into an empty store.
 * The result is false if a chunk is not correct; then the store is not
 * usable, and the caller starts again with a new one.
 */
export function loadCkpt(s: Store, f: SyncFile, h: CkptHead): boolean {
	return decode(s, f, h, false);
}

/** Check a flushed checkpoint against the writer without building a second set of maps. */
export function verifyCkpt(s: Store, f: Pick<SyncFile, "read">, h: CkptHead, id: number): boolean {
	if (h.id !== id || h.version !== VERSION || !h.names || h.epoch !== s.epoch || h.seq !== s.seq ||
		h.headSeg !== s.log.seg || h.headAt !== s.log.pos || h.coldSeg !== s.cold.seg || h.coldAt !== s.cold.pos ||
		h.line !== s.line || h.slots !== slotCount(s) || h.refs !== s.map.refs || h.retained.length !== s.retained.size ||
		h.refuse !== (s.retained.size ? RETAINED_MAPS : 0)) return false;
	let i = 0;
	for (const [gen, map] of s.retained) {
		const r = h.retained[i++]!;
		if (r.gen !== gen || r.refs * 3 !== map.words.length) return false;
	}
	return decode(s, f, h, true);
}

function decode(s: Store, f: Pick<SyncFile, "read">, h: CkptHead, verify: boolean): boolean {
	const { c, segs, map, io, inBuf } = s, dv = c.dv, seed = (s.seed ^ h.id) >>> 0;
	let at = HEAD, have = 0, pos = 0, chain = 0, slot = 0, refs = 0;
	let total = h.refs;
	for (const { gen, refs: count } of h.retained) {
		if (!Number.isSafeInteger(gen) || (!verify && s.retained.has(gen)) || count > map.clusters * 16) return false;
		total += count;
		if (total * REF_BYTES + h.slots * SLOT_BYTES > h.chunks * CHUNK) return false;
		if (!verify) s.retained.set(gen, new RetainedMap(count));
	}
	const maps = Array.from(s.retained.values());
	let index = 0, endRefs = h.refs;
	const live = newRefs();
	let cluster = -1, left = 0;
	if (!verify) {
		segs.count = Math.max(segs.count, h.slots);
		segs.nextCkpt = h.id + 1;
	}
	for (let i = 0; i < h.chunks; i++) {
		if (have - pos < CHUNK_HEAD + CHUNK) {
			c.u8.copyWithin(io, io + pos, io + have);
			have -= pos;
			pos = 0;
			const count = Math.min(IO_BUF - have, h.bytes - at);
			if (count < 0) return false;
			const n = readFully(f, c.u8.subarray(io + have, io + have + count), at);
			at += n;
			have += n;
		}
		const p = io + pos, hash = dv.getUint32(p, true), n = dv.getUint32(p + 4, true), length = dv.getUint32(p + 8, true);
		if (n > CHUNK || n > CLUSTER || length > n || pos + CHUNK_HEAD + length > have || dv.getUint32(p + 12, true) !== i) return false;
		if (c.hash(p + 4, CHUNK_HEAD - 4 + length, seed) !== hash) return false;
		chain = mix(chain, hash);
		if (length === n) c.u8.copyWithin(inBuf, p + CHUNK_HEAD, p + CHUNK_HEAD + n);
		else if (!c.decompress(p + CHUNK_HEAD, length, inBuf, n)) return false;
		pos += CHUNK_HEAD + length;
		let q = inBuf;
		const end = inBuf + n;
		for (; q < end && slot < h.slots; q += SLOT_BYTES, slot++) {
			if (q + SLOT_BYTES > end || slot >= MAX_SLOTS) return false;
			if (verify) {
				const word = segs.state[slot] ? segs.born[slot]! * 2 + 1 : segs.absent.has(slot) ? UNSURE : 0;
				if (dv.getUint32(q, true) !== segs.used[slot] || dv.getUint32(q + 4, true) !== segs.total[slot] ||
					dv.getUint32(q + 8, true) !== segs.deadAt[slot] || dv.getUint32(q + 12, true) !== word) return false;
				continue;
			}
			segs.used[slot] = dv.getUint32(q, true);
			segs.total[slot] = dv.getUint32(q + 4, true);
			segs.deadAt[slot] = dv.getUint32(q + 8, true);
			const word = dv.getUint32(q + 12, true);
			segs.state[slot] = word & 1;
			segs.born[slot] = word & 1 ? word >>> 1 : 0;
			if (word === UNSURE) segs.absent.add(slot);
		}
		for (; q < end; q += REF_BYTES, refs++) {
			const k = dv.getUint32(q, true), loc = dv.getUint32(q + 4, true);
			if (q + REF_BYTES > end || k >= map.clusters || loc >>> UNIT_BITS >= h.slots || refs >= total) return false;
			if (refs < h.refs && verify) {
				if (!left) {
					cluster = map.next(cluster + 1);
					if (cluster < 0) return false;
					left = map.lookup(cluster, live);
				}
				const r = live[--left]!;
				if (k !== cluster || loc !== r.loc || dv.getUint16(q + 8, true) !== r.len || dv.getUint16(q + 10, true) !== r.mask) return false;
			} else if (refs < h.refs) map.set(k, dv.getUint16(q + 10, true), loc, dv.getUint16(q + 8, true));
			else {
				while (refs >= endRefs) endRefs += h.retained[index++]!.refs;
				if (!segs.state[loc >>> UNIT_BITS]) return false;
				const saved = maps[index - 1]!, bits = dv.getUint32(q + 8, true);
				if (verify) {
					const a = saved.words, j = a.length - (endRefs - refs) * 3;
					if (a[j] !== k || a[j + 1] !== loc || a[j + 2] !== bits) return false;
				} else saved.add(k, loc, bits);
			}
		}
	}
	return (!verify || !left && map.next(cluster + 1) === -1 && at - have + pos === h.bytes) && chain === h.chain && slot === h.slots && refs === total;
}
