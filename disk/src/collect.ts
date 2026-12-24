// SPDX-License-Identifier: 0BSD
// The collector gives space back. It copies the live records out of the
// segments that have the least live data. Two checkpoints later, no
// checkpoint has a reference to these segments, and they become empty.

import { CLUSTER_BLOCKS, HEADER, MAX_RECORD, UNIT, UNIT_BITS, BLOCK, padded, popcount } from "./format.ts";
import type { Head, Store } from "./log.ts";
import { newRefs, type Ref } from "./map.ts";
import type { Reader } from "./read.ts";

export interface CollectLimits {
	/** Collect when the garbage is more than this many bytes, and more than this part of the used bytes. */
	garbageBytes: number;
	garbagePart: number;
	/** Do not collect a segment with less garbage than this part. */
	segmentPart: number;
	/** Segments to empty in one run. */
	victims: number;
}

/** Clusters to look at, and bytes to copy, before the collector lets other work run. */
const SCAN_STEP = 65536, COPY_STEP = 524288;

export class Collector {
	readonly s: Store;
	readonly r: Reader;
	/** Segments with a record that is not correct: they stay as they are. */
	readonly bad = new Set<number>();
	#refs = newRefs();

	constructor(s: Store, r: Reader) {
		this.s = s;
		this.r = r;
	}

	#sealed(i: number): boolean {
		const { segs, log, cold } = this.s;
		return segs.state[i] === 1 && i !== log.seg && i !== cold.seg && i !== log.next && i !== cold.next && !this.s.retains(i);
	}

	/** Bytes without live data in the segments that are complete. */
	garbage(): number {
		let n = 0;
		for (let i = 0; i < this.s.segs.count; i++) if (this.#sealed(i)) n += this.s.segs.garbage(i);
		return n;
	}

	/** Segments without live data that still take space. */
	dead(): number[] {
		const { segs } = this.s, out: number[] = [];
		for (let i = 0; i < segs.count; i++) if (this.#sealed(i) && !segs.live[i]) out.push(i);
		return out;
	}

	/** The segments to empty now, the ones with the most garbage first. */
	pick(l: CollectLimits): number[] {
		const { segs } = this.s, g = this.garbage();
		if (g <= l.garbageBytes || g <= l.garbagePart * segs.bytes) return [];
		const list: number[] = [];
		for (let i = 0; i < segs.count; i++) {
			if (this.#sealed(i) && segs.live[i] && !this.bad.has(i) && segs.garbage(i) >= l.segmentPart * segs.used[i]!) list.push(i);
		}
		const part = (i: number) => segs.live[i]! / segs.total[i]!;
		return list.sort((a, b) => part(a) - part(b)).slice(0, l.victims);
	}

	/**
	 * Copy the live records of the victims to the cold head, in the order of
	 * the guest's addresses. `pause` lets other work run. An error stops the
	 * run: what is already copied stays valid. Without `join`, the copies
	 * never take more space than the victims have: that is for a full host.
	 */
	async run(victims: number[], pause: () => Promise<void>, join = true): Promise<void> {
		const { map, segs } = this.s, set = new Set(victims), refs = newRefs();
		let held = 0;
		try {
			for (; held < victims.length;) await segs.hold(victims[held++]!);
			let work = 0;
			for (let c = map.next(0); c >= 0; c = map.next(c + 1)) {
				let hit = false;
				for (let i = map.lookup(c, refs) - 1; i >= 0; i--) hit ||= set.has(refs[i]!.loc >>> UNIT_BITS);
				if (hit) work += await this.#move(c, set, join);
				else work += COPY_STEP / SCAN_STEP;
				if (work >= COPY_STEP) {
					work = 0;
					await pause();
				}
			}
		} finally {
			for (const v of victims.slice(0, held)) segs.release(v);
		}
	}

	/** Move the data of cluster c out of the victims; the result is the count of bytes copied. */
	async #move(c: number, set: Set<number>, join: boolean): Promise<number> {
		const held: number[] = [];
		try {
			return await this.#moveHeld(c, set, held, join);
		} finally {
			for (const h of held) this.s.segs.release(h);
		}
	}

	async #moveHeld(c: number, set: Set<number>, held: number[], join: boolean): Promise<number> {
		const { s, r } = this, { map, segs, cold } = s, refs = this.#refs;
		let copied = 0;
		for (;;) {
			// Other work can run while this waits, so each turn starts with a new lookup.
			const n = map.lookup(c, refs);
			let from = -1, hot = false, missing = -1;
			for (let i = 0; i < n; i++) {
				const seg = refs[i]!.loc >>> UNIT_BITS;
				if (set.has(seg)) from = i;
				if (seg === s.log.seg) hot = true;
				if (!segs.get(seg)) missing = seg;
			}
			if (from < 0) return copied;
			if (missing >= 0) {
				held.push(missing);
				await segs.hold(missing);
				continue;
			}
			const room = s.reserve(cold, MAX_RECORD);
			if (room !== true) {
				await room;
				continue;
			}
			try {
				// Join the parts of a cluster that is not in use now: fewer references, and fewer reads later.
				if (join && n > 1 && !hot) return this.#join(c, refs, n);
				const ref = refs[from]!, before = cold.pos;
				this.#copy(cold, c, ref);
				copied += cold.pos - before + ref.len * UNIT;
			} catch (e) {
				const seg = refs[from]!.loc >>> UNIT_BITS;
				this.bad.add(seg);
				set.delete(seg);
				throw e;
			}
		}
	}

	/** Copy one record, or the part of it that is live. */
	#copy(h: Head, c: number, ref: Ref): void {
		const { s, r } = this, u8 = s.c.u8, l = r.load(c, ref.loc, ref.len);
		if (l.mask === ref.mask) {
			const size = padded(HEADER + l.head.length), to = h.buf + h.len;
			u8.copyWithin(to, l.raw, l.raw + size);
			s.place(h, c, ref.mask, 0, size);
			return;
		}
		let to = s.inBuf;
		for (let b = 0, at = l.at; b < CLUSTER_BLOCKS; b++) {
			if (!(l.mask >> b & 1)) continue;
			if (ref.mask >> b & 1) {
				u8.copyWithin(to, at, at + BLOCK);
				to += BLOCK;
			}
			at += BLOCK;
		}
		s.data(h, c, ref.mask, 0, l.head.seq);
	}

	/** Write all live blocks of a cluster as one record. */
	#join(c: number, refs: Ref[], n: number): number {
		const { s, r } = this, u8 = s.c.u8;
		let mask = 0, seq = 0, bytes = 0;
		for (let i = 0; i < n; i++) mask |= refs[i]!.mask;
		for (let i = 0; i < n; i++) {
			const ref = refs[i]!, l = r.load(c, ref.loc, ref.len);
			seq = Math.max(seq, l.head.seq);
			bytes += ref.len * UNIT;
			for (let m = ref.mask; m; m &= m - 1) {
				const below = (m & -m) - 1;
				const from = l.at + popcount(l.mask & below) * BLOCK, to = s.inBuf + popcount(mask & below) * BLOCK;
				u8.copyWithin(to, from, from + BLOCK);
			}
		}
		const before = s.cold.pos;
		s.data(s.cold, c, mask, 0, seq);
		return bytes + s.cold.pos - before;
	}
}
