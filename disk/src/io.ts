// SPDX-License-Identifier: 0BSD
// Guest requests: a Job walks over the memory views of one request, one
// cluster at a time. A step either does its work now or gives a promise: the
// caller waits for it and calls the step again.

import { BLOCK, CLUSTER, CLUSTER_BLOCKS, MAX_RECORD, UNIT, UNIT_BITS, popcount } from "./format.ts";
import { IO_BUF, type Store } from "./log.ts";
import { newRefs } from "./map.ts";
import type { Reader } from "./read.ts";

export class Job {
	readonly off: number;
	readonly len: number;
	/** Bytes that are complete. */
	at = 0;
	/** Segments that this request holds open until the current cluster is complete. */
	held: number[] = [];
	#views: Uint8Array[];
	/** The view of the last access, and its offset in the request. */
	#i = 0;
	#base = 0;

	constructor(off: number, views: Uint8Array[]) {
		this.off = off;
		this.#views = views;
		let n = 0;
		for (const v of views) n += v.length;
		this.len = n;
	}

	/** Call fn for each part of the views that is in [at, at + n) of the request. */
	#each(at: number, n: number, fn: (v: Uint8Array, from: number, count: number, done: number) => void): void {
		if (at < this.#base) this.#i = this.#base = 0;
		for (let done = 0; done < n;) {
			let v = this.#views[this.#i]!;
			while (at + done >= this.#base + v.length) {
				this.#base += v.length;
				v = this.#views[++this.#i]!;
			}
			const from = at + done - this.#base, count = Math.min(v.length - from, n - done);
			fn(v, from, count, done);
			done += count;
		}
	}

	/** Copy n bytes at `at` of the request to address `to` of the codec memory. */
	gather(u8: Uint8Array, to: number, at: number, n: number): void {
		this.#each(at, n, (v, from, count, done) => u8.set(from || count < v.length ? v.subarray(from, from + count) : v, to + done));
	}

	/** Copy n bytes from address `from` of the codec memory to `at` of the request. */
	scatter(u8: Uint8Array, src: number, at: number, n: number): void {
		this.#each(at, n, (v, from, count, done) => v.set(u8.subarray(src + done, src + done + count), from));
	}

	zero(at: number, n: number): void {
		this.#each(at, n, (v, from, count) => v.fill(0, from, from + count));
	}
}

/** Write the next clusters of a request to the log. All offsets are multiples of BLOCK. */
export function writeStep(s: Store, j: Job): Promise<void> | null {
	while (j.at < j.len) {
		const room = s.reserveLog(MAX_RECORD);
		if (room !== true) return room;
		const pos = j.off + j.at, c = Math.floor(pos / CLUSTER), first = pos % CLUSTER / BLOCK;
		const n = Math.min(CLUSTER_BLOCKS - first, (j.len - j.at) / BLOCK);
		j.gather(s.c.u8, s.inBuf, j.at, n * BLOCK);
		s.write(c, (1 << n) - 1 << first);
		s.stats.guestBytes += n * BLOCK;
		j.at += n * BLOCK;
	}
	return null;
}

const refs = newRefs(), peek = newRefs();

/** Read the next clusters of a request. Offsets can be any byte. */
export function readStep(s: Store, r: Reader, j: Job): Promise<unknown> | null {
	const { map, segs } = s, u8 = s.c.u8;
	while (j.at < j.len) {
		const pos = j.off + j.at, c = Math.floor(pos / CLUSTER), start = c * CLUSTER;
		const lo = pos - start, hi = Math.min(CLUSTER, lo + j.len - j.at);
		const want = (1 << Math.ceil(hi / BLOCK)) - (1 << Math.floor(lo / BLOCK));
		const n = map.lookup(c, refs);
		for (let i = 0; i < n; i++) {
			const seg = refs[i]!.loc >>> UNIT_BITS;
			if (refs[i]!.mask & want && !segs.get(seg)) {
				j.held.push(seg);
				return segs.hold(seg);
			}
		}
		/** Offset in the request of byte 0 of the cluster. */
		const zero = start - j.off;
		let left = want;
		for (let i = 0; i < n; i++) {
			const { loc, len, mask } = refs[i]!, hit = mask & want;
			if (!hit) continue;
			left &= ~hit;
			const l = r.cached(loc) ?? r.load(c, loc, len, r.holds(loc, len) ? 0 : run(s, c, loc, len, j), hit !== mask);
			for (let m = hit; m;) {
				// One copy for each run of blocks that are together in the record and in the request.
				const b = 31 - Math.clz32(m & -m);
				let e = b + 1;
				while (m >> e & 1) e++;
				m &= ~((1 << e) - (1 << b));
				const from = Math.max(lo, b * BLOCK), to = Math.min(hi, e * BLOCK);
				j.scatter(u8, l.at + popcount(l.mask & (1 << b) - 1) * BLOCK + from - b * BLOCK, zero + from, to - from);
			}
		}
		for (let b = Math.floor(lo / BLOCK); left >> b; b++) if (left >> b & 1) {
			const from = Math.max(lo, b * BLOCK);
			j.zero(zero + from, Math.min(hi, (b + 1) * BLOCK) - from);
		}
		j.at += hi - lo;
		if (j.held.length) letGo(s, j);
	}
	return null;
}

/** Release the segments of a request. */
export function letGo(s: Store, j: Job): void {
	for (const seg of j.held) s.segs.release(seg);
	j.held = [];
}

/** Bytes of the record at loc and of the records behind it that the request wants next: one file read gets them all. */
function run(s: Store, c: number, loc: number, len: number, j: Job): number {
	const last = Math.floor((j.off + j.len - 1) / CLUSTER);
	let n = len;
	while (++c <= last && n * UNIT < IO_BUF - MAX_RECORD && s.map.lookup(c, peek) === 1 && peek[0]!.loc === loc + n) n += peek[0]!.len;
	return n * UNIT;
}
