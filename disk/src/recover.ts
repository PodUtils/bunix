// SPDX-License-Identifier: 0BSD
// Recovery: load the newest correct checkpoint, then replay the log after it
// up to the first record that is not the next one.

import { CorruptDiskError, readFully, type SyncFile } from "./backend.ts";
import { loadCkpt, readCkptHead, type CkptHead } from "./ckpt.ts";
import { CLUSTER_BLOCKS, DATA, EPOCH, HEADER, LINK, MAX_RECORD, TRIM, UNIT, UNIT_BITS, checkRecord, getHeader, padded, popcount } from "./format.ts";
import { IO_BUF, type Store } from "./log.ts";

export interface Recovery {
	/** The checkpoint in use, and which file has it. */
	id: number;
	slot: number;
	/** The older checkpoint was used, because the newer one is damaged. */
	fallback: boolean;
	/** Records and bytes that the replay used. */
	records: number;
	bytes: number;
}

/**
 * The epoch is random. A counter is not sufficient: a session that lost its
 * EPOCH record in a power cut leaves records, and the next session must not
 * use the same number, or the two sets of records look like one log.
 */
const newEpoch = (): number => crypto.getRandomValues(new Uint32Array(1))[0]!;

/** The checkpoints in the two files, newest first. */
export function findCkpts(s: Store, files: SyncFile[]): Array<CkptHead & { slot: number }> {
	return files
		.map((f, slot) => ({ slot, h: readCkptHead(s.c, s.io, f, s.seed, s.super.uid) }))
		.flatMap(({ slot, h }) => (h ? [{ ...h, slot }] : []))
		.sort((a, b) => b.id - a.id);
}

/** Reads records from one segment through the I/O buffer. */
class Scan {
	readonly s: Store;
	readonly f: SyncFile;
	/** The buffer has bytes [from, from + have) of the file. */
	from = 0;
	have = 0;
	/** The buffer has the end of the file. */
	end = false;

	constructor(s: Store, f: SyncFile) {
		this.s = s;
		this.f = f;
	}

	/** The address of the bytes at `at` with room for a full record, and how many of them are from the file. */
	view(at: number): { p: number; n: number } {
		if (!this.end && at + MAX_RECORD > this.from + this.have) {
			const { c, io } = this.s;
			this.have = readFully(this.f, c.u8.subarray(io, io + IO_BUF), at);
			this.from = at;
			this.end = this.have < IO_BUF;
		}
		return { p: this.s.io + at - this.from, n: this.from + this.have - at };
	}
}

/**
 * Replay the log after the checkpoint. At the end, the log head is after the
 * last correct record, and everything behind it is cut off.
 */
export async function replay(s: Store, h: CkptHead): Promise<{ records: number; bytes: number }> {
	const { segs, map, c } = s;
	let seg = h.headSeg, at = h.headAt, seq = h.seq, epoch = h.epoch, records = 0, bytes = 0;
	let file = await segs.hold(seg), scan = new Scan(s, file);
	for (;;) {
		const { p, n } = scan.view(at), r = n >= HEADER ? getHeader(c, p) : null;
		if (!r || r.seq !== seq || HEADER + r.length > n || at + padded(HEADER + r.length) > s.segBytes) break;
		// Only an EPOCH or a LINK can start a new session, and it names the epoch before it.
		if (r.epoch !== epoch && !((r.type === EPOCH || r.type === LINK) && r.where === epoch)) break;
		if (!checkRecord(c, p, r, s.seed)) break;
		const size = padded(HEADER + r.length);
		if (r.type === DATA) {
			if (r.where >= map.clusters || !r.mask) break;
			if (r.arg) map.clear(r.where, r.arg);
			map.set(r.where, r.mask, (seg << UNIT_BITS | at / UNIT) >>> 0, size / UNIT);
			segs.total[seg] = segs.total[seg]! + popcount(r.mask);
		} else if (r.type === TRIM) s.applyTrim(r.where, Math.min(r.arg, map.clusters * CLUSTER_BLOCKS - r.where));
		else if (r.type !== EPOCH && r.type !== LINK) break;
		epoch = r.epoch;
		seq++;
		records++;
		at += size;
		bytes += size;
		segs.used[seg] = at;
		// These bytes can still be in the cache of the host: the session before this one can have ended without a flush.
		segs.dirty.add(seg);
		if (r.type === LINK) {
			// It stays open without a hold, because it is dirty.
			segs.release(seg);
			seg = r.arg;
			at = 0;
			if (seg >= segs.count) throw new CorruptDiskError(`the log continues in segment ${seg}, which is missing`);
			segs.adopt(seg);
			segs.used[seg] = segs.total[seg] = 0;
			file = await segs.hold(seg);
			scan = new Scan(s, file);
		}
	}
	if (file.getSize() > at) file.truncate(at);
	segs.dirty.add(seg);
	segs.used[seg] = at;
	s.setHead(s.log, seg, at);
	s.lengthen(s.log);
	s.seq = seq;
	s.epochBefore = epoch;
	s.epoch = newEpoch();
	s.sinceCkpt = bytes;
	if (h.coldSeg >= 0) {
		const cold = await segs.hold(h.coldSeg);
		if (cold.getSize() > h.coldAt) cold.truncate(h.coldAt);
		s.setHead(s.cold, h.coldSeg, h.coldAt);
		s.lengthen(s.cold);
	}
	return { records, bytes };
}
