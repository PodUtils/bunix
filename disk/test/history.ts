// SPDX-License-Identifier: 0BSD
// What a disk can legally contain after a crash.
//
// Each guest change has a number. Each sector of the data has the number of
// its change, its block and its place, so a reader knows which change it
// sees. The history keeps the versions of each block. After a crash:
//
//   sector rule  each sector is from the last change before the last
//                completed flush, or from a later one. Each disk must obey.
//   order rule   there is one point P in the order of the changes: all
//                changes before P are there, and none after it. The change at
//                P itself can be there in part. SegDisk promises this too.

export const BLOCK = 4096, SECTOR = 512;

interface Version {
	op: number;
	zero: boolean;
}

export class History {
	readonly blocks: number;
	/** The versions of each block, oldest first. Each list starts with a zero block. */
	#v: Version[][];
	/** The number of the newest change, and of the newest one that a completed flush covers. */
	op = 0;
	flushed = 0;

	constructor(blocks: number) {
		this.blocks = blocks;
		this.#v = Array.from({ length: blocks }, () => [{ op: 0, zero: true }]);
	}

	/** Start a change of blocks [first, first + count); the result is its data (null for a discard). */
	change(first: number, count: number, zero: boolean, noise: () => number): Uint8Array | null {
		const op = ++this.op;
		for (let b = first; b < first + count; b++) this.#v[b]!.push({ op, zero });
		if (zero) return null;
		const data = new Uint8Array(count * BLOCK), w = new Uint32Array(data.buffer);
		const dense = noise() < 0.5;
		for (let s = 0; s < count * 8; s++) {
			const at = s * SECTOR / 4;
			w[at] = op;
			w[at + 1] = first + (s >> 3);
			w[at + 2] = s & 7;
			if (dense) for (let i = 3; i < SECTOR / 4; i += 2) w[at + i] = noise() * 0xffffffff;
		}
		return data;
	}

	/** Check the whole content. The result is a message for the first violation, or null. */
	check(all: Uint8Array, order: boolean): string | null {
		const w = new Uint32Array(all.buffer, all.byteOffset, all.length / 4);
		let lo = this.flushed, hi = this.op;
		const zeros: number[] = [], seen = new Map<number, number>();
		for (let b = 0; b < this.blocks; b++) {
			const list = this.#v[b]!;
			let oldest = list.length - 1;
			while (oldest > 0 && list[oldest]!.op > this.flushed) oldest--;
			let first = -1;
			for (let s = 0; s < 8; s++) {
				const at = (b * BLOCK + s * SECTOR) / 4, op = w[at]!;
				if (op && (w[at + 1] !== b || w[at + 2] !== s)) return `block ${b} sector ${s}: data of block ${w[at + 1]} sector ${w[at + 2]}`;
				if (!op && all.subarray(at * 4, at * 4 + SECTOR).some((x) => x)) return `block ${b} sector ${s}: damaged data`;
				const i = op ? list.findIndex((v) => v.op === op && !v.zero) : -1;
				if (op && i < 0) return `block ${b} sector ${s}: change ${op}, which a recovery removed or which never was there`;
				if (op && i < oldest) return `block ${b} sector ${s}: change ${op}, but a completed flush covers change ${list[oldest]!.op}`;
				if (!op && !list.slice(oldest).some((v) => v.zero)) return `block ${b} sector ${s}: zeros, but a completed flush covers change ${list[oldest]!.op}`;
				if (s === 0) first = op;
				else if (order && op !== first) return `block ${b}: parts of changes ${first} and ${op}`;
			}
			if (!order) continue;
			if (!first) zeros.push(b);
			else {
				const i = list.findIndex((v) => v.op === first);
				seen.set(b, i);
				lo = Math.max(lo, list[i]!.op);
				hi = Math.min(hi, list[i + 1]?.op ?? this.op);
			}
		}
		if (!order) return null;
		if (lo > hi) return `no order: change ${lo} is there, change ${hi} is not`;
		for (let p = hi; p >= lo; p--) {
			// The newest version up to P must be zero, or the one before it if P is there in part.
			const at = zeros.map((b) => {
				const list = this.#v[b]!;
				let i = list.length - 1;
				while (list[i]!.op > p) i--;
				if (!list[i]!.zero && list[i]!.op === p) i--;
				return i >= 0 && list[i]!.zero ? i : -1;
			});
			if (at.includes(-1)) continue;
			zeros.forEach((b, k) => seen.set(b, at[k]!));
			for (const [b, i] of seen) this.#v[b]!.length = i + 1;
			return null;
		}
		return `no order: a discard between changes ${lo} and ${hi} is not there`;
	}

	/** After a crash of a disk without the order rule: the content is what it is now. */
	forget(): void {
		this.#v = this.#v.map((list) => list.slice());
	}
}
