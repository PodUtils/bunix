// SPDX-License-Identifier: 0BSD
// What a disk can legally contain after a crash.
//
// Each guest change has a number. Each sector of the data has the number of
// its change, its block and its place, and the other bytes come from these
// three. A reader thus knows which change it sees, and finds each wrong byte.
// The history keeps the versions of each block. After a crash:
//
//   sector rule  each sector is from the last change before the last
//                completed flush, or from a later one. Each disk must obey.
//   order rule   there is one point P in the order of the changes: all
//                changes before P are there, and none after it. The change at
//                P itself can be there in part. SegDisk promises this too.

export const BLOCK = 4096, SECTOR = 512;

/** A sector with bytes that no change made. */
export const DAMAGED = 0xffffffff;

/** The words of a sector after its first three. Half of the changes have data that does not compress well. */
function filler(op: number, block: number, sector: number, w: Uint32Array, at: number, write: boolean): boolean {
	let x = Math.imul(op, 0x9e3779b1) ^ Math.imul(block * 8 + sector + 1, 0x85ebca77);
	const dense = Math.imul(op, 0x9e3779b1) >>> 31;
	for (let i = 3; i < SECTOR / 4; i++) {
		let v = op;
		if (dense && i & 1) {
			x ^= x << 13;
			x ^= x >>> 17;
			x ^= x << 5;
			v = x >>> 0;
		}
		if (write) w[at + i] = v;
		else if (w[at + i] !== v) return false;
	}
	return true;
}

/** The data of a change. */
export function dataOf(op: number, first: number, count: number): Uint8Array<ArrayBuffer> {
	const data = new Uint8Array(count * BLOCK), w = new Uint32Array(data.buffer);
	for (let s = 0; s < count * 8; s++) {
		const at = s * SECTOR / 4, block = first + (s >> 3);
		w[at] = op;
		w[at + 1] = block;
		w[at + 2] = s & 7;
		filler(op, block, s & 7, w, at, true);
	}
	return data;
}

/** For each sector of `bytes`, which start at block `first`: the number of its change, 0 for zeros, or DAMAGED. */
export function changesIn(bytes: Uint8Array, first = 0): Uint32Array {
	const w = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4), out = new Uint32Array(bytes.length / SECTOR);
	for (let s = 0; s < out.length; s++) {
		const at = s * SECTOR / 4, op = w[at]!, block = first + (s >> 3);
		let good = true;
		if (op) good = w[at + 1] === block && w[at + 2] === (s & 7) && filler(op, block, s & 7, w, at, false);
		else for (let i = 1; i < SECTOR / 4 && good; i++) good = !w[at + i];
		out[s] = good ? op : DAMAGED;
	}
	return out;
}

interface Version {
	op: number;
	zero: boolean;
	/** The last crash left this version: it is durable, whatever its number is. */
	base?: boolean;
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
		this.#v = Array.from({ length: blocks }, () => [{ op: 0, zero: true, base: true }]);
	}

	/** Start a change of blocks [first, first + count): a discard with `zero`, else a write of dataOf(). The result is its number. */
	change(first: number, count: number, zero: boolean): number {
		const op = ++this.op;
		for (let b = first; b < first + count; b++) this.#v[b]!.push({ op, zero });
		return op;
	}

	/** A read from block `first`, as changesIn() gives it, while no change is in progress: a message if it is not the newest content, or null. */
	wrong(found: Uint32Array, first: number): string | null {
		for (let s = 0; s < found.length; s++) {
			const b = first + (s >> 3), { op, zero } = this.#v[b]!.at(-1)!, must = zero ? 0 : op;
			if (found[s] !== must) return `a read of block ${b} sector ${s & 7} gives change ${found[s] === DAMAGED ? "?" : found[s]}, not ${must}`;
		}
		return null;
	}

	/** Change p is there in part: it must be a part from its start on, in complete clusters. */
	#hole(found: Uint32Array, p: number): boolean {
		let old = Infinity;
		for (let b = 0; b < this.blocks; b++) {
			const list = this.#v[b]!, i = list.findIndex((v) => v.op === p);
			if (i <= 0 || list[i]!.zero && list[i - 1]!.zero) continue;
			if (found[b * 8] !== (list[i]!.zero ? 0 : p)) old = Math.min(old, b >> 4);
			else if (b >> 4 >= old) return true;
		}
		return false;
	}

	/** Check the whole content, as changesIn() gives it. The result is a message for the first violation, or null. With `look`, the history stays as it is. */
	check(found: Uint32Array, order: boolean, look = false): string | null {
		let lo = this.flushed, hi = this.op;
		const zeros: number[] = [], seen = new Map<number, number>();
		for (let b = 0; b < this.blocks; b++) {
			const list = this.#v[b]!;
			let oldest = list.length - 1;
			while (oldest > 0 && (list[oldest]!.base || list[oldest]!.op > this.flushed)) oldest--;
			let first = -1;
			for (let s = 0; s < 8; s++) {
				const op = found[b * 8 + s]!;
				if (op === DAMAGED) return `block ${b} sector ${s}: damaged data`;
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
		if (!order) {
			// The next sessions start from what is there now. A block can have parts of more than one change.
			for (let b = 0; b < this.blocks; b++) {
				this.#v[b] = [...new Set(found.subarray(b * 8, b * 8 + 8))].map((op) => ({ op, zero: !op, base: true }));
			}
			return null;
		}
		if (lo > hi) return `no order: change ${lo} is there, change ${hi} is not`;
		for (let p = hi; p >= lo; p--) {
			if (p > this.flushed && this.#hole(found, p)) continue;
			// The newest version up to P must be zero, or the one before it if P is there in part.
			const at = zeros.map((b) => {
				const list = this.#v[b]!;
				let i = list.length - 1;
				while (list[i]!.op > p) i--;
				if (p > this.flushed && !list[i]!.zero && list[i]!.op === p) i--;
				return i >= 0 && list[i]!.zero ? i : -1;
			});
			if (at.includes(-1)) continue;
			if (look) return null;
			zeros.forEach((b, k) => seen.set(b, at[k]!));
			for (const [b, i] of seen) this.#v[b]!.length = i + 1;
			// A guest that starts takes what it reads as durable.
			this.flushed = this.op;
			return null;
		}
		return `no order: a discard between changes ${lo} and ${hi} is not there`;
	}
}
