// SPDX-License-Identifier: 0BSD
// A pack (pack.ts) that is read in place, in a file of the user: no copy of
// it goes to the storage of the browser. The index says where each cluster
// is. An export makes it, and it is stored after the pack.
//
//   0  8 bytes  magic
//   8  u32 hash     XXH32 of all that follows, seed PACK_SEED
//  12  u32 version, features to refuse, features to ignore (slots.ts)
//  24  u32 count of the records
//  28  u32 place of the first record in the pack
//  32  zeros to byte 64
//  64  for each record: u32 cluster, u32 place after the first record in
//      units of UNIT, u16 length in units, u16 mask of its blocks
//
// The hash of each record is checked at each read, so a file that changed in
// place is an error and never wrong data.

import type { Point } from "./super.ts";
import { CorruptDiskError } from "./backend.ts";
import { Codec } from "./codec.ts";
import { BLOCK, CLUSTER, DATA, HEADER, LZ4, MAX_RECORD, RAW, UNIT, checkRecord, getHeader, popcount } from "./format.ts";
import type { RecordPlace } from "./image.ts";
import { END, ImageReader, PACK_SEED, type PackHead } from "./pack.ts";
import { VERSION, mustKnow } from "./slots.ts";

const MAGIC = "SEGINDX\n", HEAD = 64, ENTRY = 12;
/** Bytes to read at once: after a read in another place, and while reads go on in order, which is: at most NEAR behind another read. */
const SHORT = 65536, LONG = 524288, NEAR = 262144;
/** Pieces of the file to keep, and clusters that are decompressed. */
const PIECES = 8, CLUSTERS = 8;

interface Piece {
	from: number;
	end: number;
	/** The record after it. */
	next: number;
	data: Promise<Uint8Array>;
}

/** A part of a file of the user. read() gives exactly n bytes, or an error. */
export interface Bytes {
	readonly size: number;
	read(at: number, n: number): Promise<Uint8Array>;
}

/** What a layer (layer.ts) lies on: the content of a disk that does not change. */
export interface Base {
	/** Two bases with the same id have the same content. */
	readonly id: string;
	readonly head: PackHead;
	/** The blocks of cluster c that have data. */
	mask(c: number): number;
	/** The first cluster at or after c that has data, or -1. */
	next(c: number): number;
	/** Call `use` with the blocks of mask(c), without gaps. They are correct only during the call. */
	load(c: number, use: (data: Uint8Array) => void): Promise<void>;
}

/** The id of the file with the content of `point` and this index: its hash has the place of each record in it. */
export const idOf = (point: Point, index: Uint8Array): string =>
	`${point.id}.${point.gen}.${new DataView(index.buffer, index.byteOffset).getUint32(8, true).toString(16).padStart(8, "0")}`;

/** Collects the records of an export. */
export class IndexWriter {
	#c = new Codec([LONG + HEAD]);
	#entries: Uint8Array = new Uint8Array(65536 * ENTRY);
	#count = 0;
	#first = 0;

	/** For ExportOptions.onRecord. */
	readonly add = (r: RecordPlace): void => {
		if (!this.#count) this.#first = r.at;
		const at = this.#count++ * ENTRY;
		if (at === this.#entries.length) {
			const more = new Uint8Array(2 * at);
			more.set(this.#entries);
			this.#entries = more;
		}
		const dv = new DataView(this.#entries.buffer, at, ENTRY);
		dv.setUint32(0, r.c, true);
		dv.setUint32(4, (r.at - this.#first) / UNIT, true);
		dv.setUint16(8, r.bytes / UNIT, true);
		dv.setUint16(10, r.mask, true);
	};

	/** The index of all records so far. */
	bytes(): Uint8Array<ArrayBuffer> {
		const out = new Uint8Array(HEAD + this.#count * ENTRY), dv = new DataView(out.buffer);
		for (let i = 0; i < 8; i++) out[i] = MAGIC.charCodeAt(i);
		[VERSION, 0, 0, this.#count, this.#first].forEach((v, i) => dv.setUint32(12 + 4 * i, v, true));
		out.set(this.#entries.subarray(0, this.#count * ENTRY), HEAD);
		dv.setUint32(8, hashOf(this.#c, out), true);
		return out;
	}
}

/** One hash for a text of any length: each part has the hash of the part before it as its seed. */
function hashOf(c: Codec, bytes: Uint8Array): number {
	let h = PACK_SEED;
	for (let at = 12; at < bytes.length; at += LONG) {
		const part = bytes.subarray(at, at + LONG);
		c.u8.set(part, c.buffers[0]!);
		h = c.hash(c.buffers[0]!, part.length, h);
	}
	return h;
}

const damaged = (why: string) => new CorruptDiskError(`the file of the disk is damaged: ${why}`);

export class PackFile implements Base {
	readonly id: string;
	readonly head: PackHead;
	#pack: Bytes;
	/** Of its records. */
	#seed: number;
	#c = new Codec([MAX_RECORD, ...Array<number>(CLUSTERS).fill(CLUSTER)]);
	#first: number;
	/** For each record: the cluster, and its place after #first and its length in units. */
	#where: Uint32Array;
	#at: Uint32Array;
	#len: Uint16Array;
	#mask: Uint16Array;
	/** The clusters in the codec memory, the last used one at the end. */
	#ready: { i: number; at: number }[];
	/** Pieces of the file, the last used one at the end. */
	#pieces: Piece[] = [];

	private constructor(pack: Bytes, head: PackHead, seed: number, index: Uint8Array) {
		const dv = new DataView(index.buffer, index.byteOffset, index.length), n = dv.getUint32(24, true);
		this.#pack = pack;
		this.#seed = seed;
		this.head = head;
		this.id = idOf(head.point, index);
		// An empty disk has no first record: then this is the place of the END.
		this.#first = n ? dv.getUint32(28, true) : pack.size - UNIT;
		this.#where = new Uint32Array(n);
		this.#at = new Uint32Array(n);
		this.#len = new Uint16Array(n);
		this.#mask = new Uint16Array(n);
		this.#ready = this.#c.buffers.slice(1).map((at) => ({ i: -1, at }));
		let end = 0, before = -1, blocks = 0;
		for (let i = 0, p = HEAD; i < n; i++, p += ENTRY) {
			const c = this.#where[i] = dv.getUint32(p, true), at = this.#at[i] = dv.getUint32(p + 4, true), len = this.#len[i] = dv.getUint16(p + 8, true), mask = this.#mask[i] = dv.getUint16(p + 10, true);
			if (c <= before || at !== end || !len || len * UNIT > MAX_RECORD || !mask || c * CLUSTER + (32 - Math.clz32(mask)) * BLOCK > head.size) throw damaged(`entry ${i} of the index`);
			before = c;
			end = at + len;
			blocks += popcount(mask);
		}
		// The record END is the last one.
		if (blocks !== head.blocks || this.#first + (end + 1) * UNIT !== pack.size) throw damaged("the index is not the index of this disk");
	}

	/** Read the header and the index, and check that the file is complete. */
	static async open(pack: Bytes, index: Bytes): Promise<PackFile> {
		const reader = new ImageReader(new ReadableStream({
			async start(ctl) {
				ctl.enqueue(await pack.read(0, Math.min(pack.size, SHORT)));
				ctl.close();
			},
		}));
		const head = await reader.head();
		if (!head) throw damaged("it has no disk");
		const bytes = index.size >= HEAD ? await index.read(0, index.size) : new Uint8Array(HEAD), dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
		if ([...MAGIC].some((ch, i) => bytes[i] !== ch.charCodeAt(0)) || hashOf(new Codec([LONG + HEAD]), bytes) !== dv.getUint32(8, true)) throw damaged("the index");
		mustKnow("the index of the file", dv.getUint32(12, true), dv.getUint32(16, true));
		if (bytes.length !== HEAD + dv.getUint32(24, true) * ENTRY) throw damaged("the length of the index");
		const f = new PackFile(pack, head, reader.seed, bytes), end = f.#c, p = end.buffers[0]!;
		end.u8.set(await pack.read(pack.size - UNIT, UNIT), p);
		const r = getHeader(end, p);
		if (!r || r.type !== END || r.length || !checkRecord(end, p, r, reader.seed) || r.arg !== f.#where.length) throw damaged("it has no end");
		return f;
	}

	/** The first record whose cluster is c or more. */
	#find(c: number): number {
		let lo = 0, hi = this.#where.length;
		while (lo < hi) {
			const mid = lo + hi >>> 1;
			if (this.#where[mid]! < c) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	mask(c: number): number {
		const i = this.#find(c);
		return this.#where[i] === c ? this.#mask[i]! : 0;
	}

	next(c: number): number {
		return this.#where[this.#find(c)] ?? -1;
	}

	async load(c: number, use: (data: Uint8Array) => void): Promise<void> {
		const i = this.#find(c);
		if (this.#where[i] !== c) throw new Error(`the file has no cluster ${c}`);
		const n = popcount(this.#mask[i]!) * BLOCK, ready = (): boolean => {
			const have = this.#ready.findIndex((r) => r.i === i);
			if (have < 0) return false;
			const [r] = this.#ready.splice(have, 1);
			this.#ready.push(r!);
			use(this.#c.u8.subarray(r!.at, r!.at + n));
			return true;
		};
		if (ready()) return;
		const raw = await this.#record(i), k = this.#c, p = k.buffers[0]!;
		// Another read of the same cluster can have it now.
		if (ready()) return;
		// No wait from here on: the buffers are for one record at a time.
		k.u8.set(raw, p);
		const r = getHeader(k, p);
		if (!r || HEADER + r.length > raw.length || !checkRecord(k, p, r, this.#seed)) throw damaged(`the data of cluster ${c}`);
		if (r.type !== DATA || r.where !== c || r.mask !== this.#mask[i] || r.seq !== i) throw damaged(`another record is in the place of cluster ${c}`);
		const slot = this.#ready.shift()!;
		slot.i = -1;
		this.#ready.push(slot);
		if (r.codec === RAW && r.length === n) k.u8.copyWithin(slot.at, p + HEADER, p + HEADER + n);
		else if (r.codec !== LZ4 || !k.decompress(p + HEADER, r.length, slot.at, n)) throw damaged(`the data of cluster ${c}`);
		slot.i = i;
		use(k.u8.subarray(slot.at, slot.at + n));
	}

	/** Read record i and those after it, up to `most` bytes, but not what is here already. */
	#fetch(i: number, most: number): Piece {
		const from = this.#at[i]! * UNIT, end = (j: number) => (this.#at[j]! + this.#len[j]!) * UNIT;
		let j = i;
		while (j + 1 < this.#at.length && end(j + 1) - from <= most && !this.#pieces.some((p) => p.from <= this.#at[j + 1]! * UNIT && end(j + 1) <= p.end)) j++;
		const piece: Piece = { from, end: end(j), next: j + 1, data: this.#pack.read(this.#first + from, end(j) - from) };
		// A read that failed must not stay: the next one tries again.
		piece.data.catch(() => { this.#pieces = this.#pieces.filter((p) => p !== piece); });
		if (this.#pieces.push(piece) > PIECES) this.#pieces.shift();
		return piece;
	}

	/** The bytes of record i. */
	async #record(i: number): Promise<Uint8Array> {
		const from = this.#at[i]! * UNIT, end = from + this.#len[i]! * UNIT;
		// A guest that reads in order sends some requests at a time, so they do not come one directly after the other.
		const near = this.#pieces.some((p) => from >= p.from && from - p.end <= NEAR);
		let p = this.#pieces.find((x) => from >= x.from && end <= x.end);
		if (p) this.#pieces.push(...this.#pieces.splice(this.#pieces.indexOf(p), 1));
		else p = this.#fetch(i, near ? LONG : SHORT);
		// The next piece is on its way before the guest asks for it.
		if (near && p.end - p.from > NEAR && end - p.from > (p.end - p.from) / 2 && p.next < this.#at.length && !this.#pieces.some((x) => x.from <= p.end && x.end > p.end)) this.#fetch(p.next, LONG);
		const data = await p.data;
		return data.subarray(from - p.from, end - p.from);
	}
}

/** A part of a File of the page or of a worker. The browser refuses the read if the file changed or is gone. */
export function partOfFile(file: Blob, from: number, size: number): Bytes {
	if (from < 0 || size < 0 || from + size > file.size) throw damaged("it is not complete");
	return {
		size,
		async read(at, n) {
			const b = new Uint8Array(await file.slice(from + at, from + at + n).arrayBuffer());
			if (b.length !== n) throw damaged("it is not complete");
			return b;
		},
	};
}
