// SPDX-License-Identifier: 0BSD
// Recovery: load the newest correct checkpoint, then replay the log after it
// up to the first record that is not the next one. Nothing is written until
// the complete log is read: it can have records of a newer program.

import { CorruptDiskError, UnsupportedDiskError, errorName, isFull, readFully, type SyncFile } from "./backend.ts";
import { readCkptHead, type CkptHead } from "./ckpt.ts";
import { CLUSTER_BLOCKS, DATA, EPOCH, HEADER, LINK, LZ4, MAX_RECORD, TRIM, UNIT, UNIT_BITS, checkRecord, getHeader, padded, popcount } from "./format.ts";
import { IO_BUF, newEpoch, type Store } from "./log.ts";
import type { Segments } from "./segments.ts";
import { VERSION } from "./slots.ts";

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

/** The checkpoints in the two files, newest first. */
export function findCkpts(s: Store, files: (SyncFile | null)[]): Array<CkptHead & { slot: number }> {
	return files
		.map((f, slot) => ({ slot, h: f && readCkptHead(s.c, s.io, f, s.seed, s.super.uid) }))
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

/** The place after the last correct record of the log. */
export interface LogEnd {
	seg: number;
	at: number;
	seq: number;
	epoch: number;
	records: number;
	bytes: number;
}

/** Replay the log after the checkpoint. This only reads the files. */
export async function replay(s: Store, h: CkptHead): Promise<LogEnd> {
	const { segs, map, c } = s;
	let seg = h.headSeg, at = h.headAt, seq = h.seq, epoch = h.epoch, records = 0, bytes = 0;
	let file = await segs.hold(seg), scan = new Scan(s, file);
	for (;;) {
		const { p, n } = scan.view(at), r = n >= HEADER ? getHeader(c, p) : null;
		if (!r || r.seq !== seq || HEADER + r.length > n || at + padded(HEADER + r.length) > s.segBytes) break;
		// A torn write has no correct hash. So this is not the end of the log: a newer program wrote it.
		if (!(r.type >= DATA && r.type <= EPOCH) || r.codec > LZ4) {
			if (!checkRecord(c, p, r, s.seed)) break;
			throw new UnsupportedDiskError(`the record at segment ${seg}, byte ${at} (type ${r.type}, codec ${r.codec})`, VERSION, 0);
		}
		// Only an EPOCH or a LINK can start a new session, and it names the epoch before it.
		if (r.epoch !== epoch && !((r.type === EPOCH || r.type === LINK) && r.where === epoch)) break;
		if (!checkRecord(c, p, r, s.seed)) break;
		const size = padded(HEADER + r.length);
		if (r.type === DATA) {
			if (r.where >= map.clusters || !r.mask) throw new CorruptDiskError(`the record at segment ${seg}, byte ${at} is for cluster ${r.where}, which is not on the disk`);
			if (r.arg) map.clear(r.where, r.arg);
			map.set(r.where, r.mask, (seg << UNIT_BITS | at / UNIT) >>> 0, size / UNIT);
			segs.total[seg] = segs.total[seg]! + popcount(r.mask);
		} else if (r.type === TRIM) s.applyTrim(r.where, Math.min(r.arg, map.clusters * CLUSTER_BLOCKS - r.where));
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
			const lost = (cause?: unknown) => new CorruptDiskError(`the log continues in segment ${seg}, which is missing`, { cause });
			if (seg >= segs.count) throw lost();
			segs.adopt(seg);
			segs.used[seg] = segs.total[seg] = 0;
			file = await segs.hold(seg).catch((e) => { throw errorName(e) === "NotFoundError" ? lost(e) : e; });
			scan = new Scan(s, file);
		}
	}
	return { seg, at, seq, epoch, records, bytes };
}

/** Continue the log at its end: everything behind it is cut off. The caller has a hold on the segment from replay(). */
export async function goOn(s: Store, h: CkptHead, end: LogEnd): Promise<void> {
	const { segs } = s, { seg, at } = end, file = segs.get(seg)!, tail = file.getSize() > at;
	if (tail) file.truncate(at);
	segs.dirty.add(seg);
	segs.used[seg] = at;
	s.setHead(s.log, seg, at);
	s.seq = end.seq;
	s.epochBefore = end.epoch;
	s.epoch = newEpoch();
	s.sinceCkpt = end.bytes;
	if (h.coldSeg >= 0) {
		const cold = await segs.hold(h.coldSeg);
		if (cold.getSize() > h.coldAt) cold.truncate(h.coldAt);
		s.setHead(s.cold, h.coldSeg, h.coldAt);
	}
	// After a kill, the end of the log can be in the cache of the host only. The guest takes what it reads now as durable.
	// This includes what is not there: a record behind the end must not come back after a power cut.
	if (end.records || tail) await s.flushLogLater();
}

/**
 * The files of the pool: make those that are missing, and make the names
 * durable. A session that ended early can leave names that are not durable
 * yet, and the first programs did not note them. If a full host refuses, the
 * disk opens. The pool then tries again when it needs these files, and the
 * keeper before the next checkpoint. `count`: segments of which the start
 * found files. The result is false if the names are not certain.
 */
export async function nameFiles(segs: Segments, h: CkptHead, count: number, missing: number[], newFiles: boolean): Promise<boolean> {
	try {
		await segs.create(missing);
		if (missing.length || count > h.slots || segs.absent.size || newFiles || !h.names) {
			await segs.be.syncNames();
			segs.absent.clear();
			segs.confirmed = true;
		}
		return true;
	} catch (e) {
		if (!isFull(e)) throw e;
		for (let i = h.names ? h.slots : 0; i < count; i++) missing.push(i);
		for (const i of missing) if (!segs.state[i]) segs.absent.add(i);
		return false;
	}
}
