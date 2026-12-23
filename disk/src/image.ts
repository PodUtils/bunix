// SPDX-License-Identifier: 0BSD
// Export and import of a disk as a stream. Neither holds the disk in memory.
//
// An export has the state of one point: the disk is sealed at its start, and
// the guest continues to write. All writes that were complete before the
// start are in it, and no later one. The pack says which point it is, and
// the disk that gets it records this point as its parent.
//
// Two formats:
//   raw   all bytes of the disk, as a disk image file has them.
//   pack  only the clusters with data, compressed: a header, then records. A
//         record has the layout of format.ts. The last one has the type END
//         and the count of the others, so an incomplete file is not a disk.
//
// The first 64 bytes of the header are the same in each version, with the
// same rule as the superblock (super.ts): 8 bytes magic, then the u32 words
// hash (of all that follows in the header), version, features to refuse, to
// ignore, length of the JSON. The JSON comes after them.

import { CorruptDiskError, DiskExistsError } from "./backend.ts";
import { CkptRefs } from "./ckpt.ts";
import type { FormatOptions, SegDisk } from "./disk.ts";
import {
	BLOCK, CLUSTER, CLUSTER_BLOCKS, DATA, HEADER, LZ4, RAW, UNIT_BITS, checkRecord, getHeader, padded, popcount, putRecord,
} from "./format.ts";
import { VERSION, mustKnow, type Point } from "./super.ts";

export const PACK_MAGIC = "SEGPACK\n", HEAD = 64, END = 5;
/** Records of a pack have their own seed, because the disk that gets them has a different uid. */
export const PACK_SEED = 0x7061636b;
/** Bytes in one piece of the output. */
const PIECE = 262144;

export interface PackHead {
	/** The content is this point. */
	point: Point;
	size: number;
	identity: string;
	/** Blocks with data, for a progress display. */
	blocks: number;
}

export interface ExportOptions {
	format?: "raw" | "pack";
	/** Called when the state of the export is fixed. */
	onPoint?: (p: Point) => void;
	/** Bytes of the disk that are complete, and all bytes. */
	onProgress?: (done: number, all: number) => void;
}

// --- export ---------------------------------------------------------------------

export function exportDisk(d: SegDisk, o: ExportOptions = {}): ReadableStream<Uint8Array<ArrayBuffer>> {
	const parts = o.format === "raw" ? rawParts(d, o) : packParts(d, o);
	return new ReadableStream({
		async pull(ctl) {
			try {
				const { value, done } = await parts.next();
				if (done) ctl.close();
				else ctl.enqueue(value);
			} catch (e) {
				ctl.error(e);
			}
		},
		async cancel() {
			await parts.return(undefined);
		},
	}, { highWaterMark: 1 });
}

/** The parts of one cluster at the time of the checkpoint. */
type Ref = { loc: number; len: number; mask: number };

/** Seal the disk, and take its map, compressed: later checkpoints write over the file. The caller holds the segments. */
async function moment(d: SegDisk, o: ExportOptions): Promise<CkptRefs> {
	const k = d.keeper;
	for (let room; (room = k.store.reserveLog(0)) !== true;) await room;
	// No request of the guest runs between the seal and the end of the checkpoint.
	const point = d.seal();
	k.checkpointNow();
	const map = new CkptRefs(k.store, k.files.ckpts[k.ckpt.slot]!);
	o.onPoint?.(point);
	return map;
}

/** Hold the segments of this moment, and give the clusters in order. */
async function* clusters(d: SegDisk, o: ExportOptions): AsyncGenerator<{ c: number; refs: Ref[] }> {
	const k = d.keeper;
	k.holds++;
	try {
		const map = await moment(d, o);
		let c = -1, refs: Ref[] = [];
		for (const r of map.refs()) {
			if (r.c !== c) {
				if (refs.length) yield { c, refs };
				c = r.c;
				refs = [];
			}
			refs.push(r);
		}
		if (refs.length) yield { c, refs };
	} finally {
		k.holds--;
	}
}

/** Put the blocks of a cluster at inBuf, without gaps. The result is the mask. */
async function gather(d: SegDisk, c: number, refs: Ref[], out: Uint8Array): Promise<number> {
	const { store: s, reader } = d.keeper;
	let mask = 0;
	for (const r of refs) mask |= r.mask;
	for (const r of refs) {
		const seg = r.loc >>> UNIT_BITS, file = s.segs.hold(seg);
		try {
			await file;
			const l = reader.load(c, r.loc, r.len);
			for (let b = 0; b < CLUSTER_BLOCKS; b++) if (r.mask >> b & 1) {
				const from = l.at + popcount(l.mask & (1 << b) - 1) * BLOCK;
				out.set(s.c.u8.subarray(from, from + BLOCK), popcount(mask & (1 << b) - 1) * BLOCK);
			}
		} finally {
			s.segs.release(seg);
		}
	}
	return mask;
}

async function* rawParts(d: SegDisk, o: ExportOptions): AsyncGenerator<Uint8Array<ArrayBuffer>> {
	const size = d.size, data = new Uint8Array(CLUSTER);
	let at = 0;
	let piece = new Uint8Array(PIECE), n = 0;
	/** Take zero bytes up to disk offset `to`. */
	function* zeros(to: number): Generator<Uint8Array<ArrayBuffer>> {
		while (at < to) {
			const k = Math.min(PIECE - n, to - at);
			n += k;
			at += k;
			if (n === PIECE) {
				yield piece;
				piece = new Uint8Array(PIECE);
				n = 0;
			}
		}
	}
	for await (const { c, refs } of clusters(d, o)) {
		yield* zeros(c * CLUSTER);
		const mask = await gather(d, c, refs, data);
		for (let b = 0; b < CLUSTER_BLOCKS && at < size; b++) {
			if (mask >> b & 1) piece.set(data.subarray(popcount(mask & (1 << b) - 1) * BLOCK).subarray(0, BLOCK), n);
			yield* zeros(at + BLOCK);
		}
		o.onProgress?.(at, size);
	}
	yield* zeros(size);
	if (n) yield piece.subarray(0, n);
	o.onProgress?.(size, size);
}

async function* packParts(d: SegDisk, o: ExportOptions): AsyncGenerator<Uint8Array<ArrayBuffer>> {
	const { store: s } = d.keeper, { c: codec, inBuf } = s;
	let first: Uint8Array<ArrayBuffer> | null = null, all = 0;
	const onPoint = (point: Point) => {
		all = s.map.blocks * BLOCK;
		first = packHead(d, { point, size: d.size, identity: d.super.identity, blocks: s.map.blocks });
		o.onPoint?.(point);
	};
	let piece = new Uint8Array(PIECE), n = 0, count = 0, done = 0;
	const data = new Uint8Array(CLUSTER), io = s.io;
	const put = (size: number): Uint8Array<ArrayBuffer> | null => {
		let full: Uint8Array<ArrayBuffer> | null = null;
		if (n + size > PIECE) {
			full = piece.subarray(0, n);
			piece = new Uint8Array(PIECE);
			n = 0;
		}
		piece.set(codec.u8.subarray(io, io + size), n);
		n += size;
		return full;
	};
	for await (const { c, refs } of clusters(d, { onPoint })) {
		if (first) yield first;
		first = null;
		const mask = await gather(d, c, refs, data), len = popcount(mask) * BLOCK;
		// From here to put() without a wait: these buffers belong to the disk.
		d.keeper.reader.forgetWindow();
		codec.u8.set(data.subarray(0, len), inBuf);
		let length = codec.compress(inBuf, len, io + HEADER, len - 1), kind = LZ4;
		if (!length) {
			codec.u8.copyWithin(io + HEADER, inBuf, inBuf + len);
			length = len;
			kind = RAW;
		}
		const full = put(putRecord(codec, io, { type: DATA, codec: kind, epoch: 0, seq: count++, mask, length, where: c, arg: 0 }, PACK_SEED));
		if (full) yield full;
		done += len;
		o.onProgress?.(done, all);
	}
	// An empty disk has no clusters.
	if (first) yield first;
	d.keeper.reader.forgetWindow();
	const full = put(putRecord(codec, io, { type: END, codec: RAW, epoch: 0, seq: count, mask: 0, length: 0, where: 0, arg: count }, PACK_SEED));
	if (full) yield full;
	yield piece.subarray(0, n);
}

function packHead(d: SegDisk, h: PackHead): Uint8Array<ArrayBuffer> {
	const c = d.codec, json = new TextEncoder().encode(JSON.stringify(h)), out = new Uint8Array(HEAD + json.length), dv = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) out[i] = PACK_MAGIC.charCodeAt(i);
	[VERSION, 0, 0, json.length].forEach((v, i) => dv.setUint32(12 + 4 * i, v, true));
	out.set(json, HEAD);
	c.u8.set(out, c.buffers[2]!);
	dv.setUint32(8, c.hash(c.buffers[2]! + 12, out.length - 12, PACK_SEED), true);
	return out;
}

/** The header of a pack, or null if the stream starts with something else; then nothing is taken from it. */
async function takeHead(d: SegDisk, p: Pieces): Promise<PackHead | null> {
	const h = (await p.take(HEAD)).slice(), dv = new DataView(h.buffer);
	if (h.length < 8 || [...PACK_MAGIC].some((ch, i) => h[i] !== ch.charCodeAt(0))) {
		p.back(h);
		return null;
	}
	const n = h.length === HEAD ? dv.getUint32(24, true) : 0, json = (await p.take(Math.min(n, CLUSTER - HEAD))).slice(), c = d.codec, at = c.buffers[2]!;
	if (!n || json.length !== n) throw new CorruptDiskError("the image is not complete");
	c.u8.set(h, at);
	c.u8.set(json, at + HEAD);
	if (c.hash(at + 12, HEAD - 12 + n, PACK_SEED) !== dv.getUint32(8, true)) throw new CorruptDiskError("the header of the image is damaged");
	mustKnow("the image", dv.getUint32(12, true), dv.getUint32(16, true));
	return JSON.parse(new TextDecoder().decode(json)) as PackHead;
}

// --- import ---------------------------------------------------------------------

/** Reads a stream in pieces of a given size. */
class Pieces {
	#r: ReadableStreamDefaultReader<Uint8Array>;
	#have: Uint8Array = new Uint8Array(0);
	bytes = 0;

	constructor(s: ReadableStream<Uint8Array>) {
		this.#r = s.getReader();
	}

	/** The next n bytes, or fewer at the end of the stream. They are correct until the next call. */
	async take(n: number): Promise<Uint8Array> {
		if (this.#have.length < n) {
			const parts = [this.#have];
			let have = this.#have.length;
			while (have < n) {
				const { value, done } = await this.#r.read();
				if (done) break;
				parts.push(value);
				have += value.length;
			}
			const all = new Uint8Array(have);
			let at = 0;
			for (const p of parts) {
				all.set(p, at);
				at += p.length;
			}
			this.#have = all;
		}
		const got = this.#have.subarray(0, n);
		this.#have = this.#have.subarray(got.length);
		this.bytes += got.length;
		return got;
	}

	/** Put bytes back that take() gave last. */
	back(b: Uint8Array): void {
		const all = new Uint8Array(b.length + this.#have.length);
		all.set(b);
		all.set(this.#have, b.length);
		this.#have = all;
		this.bytes -= b.length;
	}

	stop(why: unknown): void {
		this.#r.cancel(why).catch(() => {});
	}
}

export interface ImportOptions extends Partial<Omit<FormatOptions, "parent" | "fill">> {
	/** Bytes of the image that are complete. */
	onProgress?: (done: number) => void;
}

/**
 * Make a new disk from an image: a pack, or a raw image, whose size must be
 * given in `size`. It gets its own id, and the point of a pack becomes its
 * parent. It never goes over a complete disk: an image can be damaged at its
 * end. If the import does not finish, the files have no disk.
 */
export async function importDisk(d: SegDisk, stream: ReadableStream<Uint8Array>, o: ImportOptions = {}): Promise<void> {
	const { onProgress, ...f } = o, p = new Pieces(stream);
	try {
		if (d.complete) throw new DiskExistsError(`${d.name}: an import needs a new disk`);
		const head = await takeHead(d, p);
		if (head) {
			await d.format({ ...f, size: Math.max(f.size ?? 0, head.size), identity: f.identity ?? head.identity, parent: head.point, fill: () => unpack(d, p, onProgress) });
			return;
		}
		if (!f.size) throw new Error("a raw image needs the size of the disk");
		await d.format({ ...f, size: f.size, fill: async () => {
			for (let at = 0; ;) {
				const b = await p.take(CLUSTER);
				if (!b.length) return;
				if (at + b.length > d.size) throw new Error("the image is larger than the disk");
				const len = Math.ceil(b.length / BLOCK) * BLOCK, whole = len === b.length ? b : new Uint8Array(len);
				if (whole !== b) whole.set(b);
				await d.write(at, [whole]);
				at += b.length;
				onProgress?.(at);
			}
		} });
	} catch (e) {
		p.stop(e);
		throw e;
	}
}

async function unpack(d: SegDisk, p: Pieces, onProgress?: (done: number) => void): Promise<void> {
	const c = d.codec, s = d.store, io = s.io, damaged = () => new CorruptDiskError(`the image is damaged at byte ${p.bytes}`);
	const data = new Uint8Array(CLUSTER);
	for (let i = 0; ; i++) {
		const h = await p.take(HEADER);
		if (h.length < HEADER) throw new CorruptDiskError("the image is not complete");
		const saved = h.slice(), length = new DataView(saved.buffer).getUint32(20, true);
		if (length > CLUSTER) throw damaged();
		const rest = await p.take(padded(HEADER + length) - HEADER);
		d.keeper.reader.forgetWindow();
		c.u8.set(saved, io);
		c.u8.set(rest, io + HEADER);
		const r = getHeader(c, io);
		if (!r || rest.length < length || !checkRecord(c, io, r, PACK_SEED) || r.seq !== i) throw damaged();
		if (r.type === END) return;
		const n = popcount(r.mask) * BLOCK;
		if (r.type !== DATA || !n || (r.where + 1) * CLUSTER > Math.ceil(d.size / CLUSTER) * CLUSTER) throw damaged();
		if (r.codec === RAW ? length !== n : !c.decompress(io + HEADER, length, s.out, n)) throw damaged();
		const from = r.codec === RAW ? io + HEADER : s.out;
		data.set(c.u8.subarray(from, from + n));
		for (let b = 0, at = 0; b < CLUSTER_BLOCKS; b++) {
			if (!(r.mask >> b & 1)) continue;
			let e = b;
			while (r.mask >> e & 1) e++;
			await d.write(r.where * CLUSTER + b * BLOCK, [data.subarray(at, at + (e - b) * BLOCK)]);
			at += (e - b) * BLOCK;
			b = e;
		}
		onProgress?.(p.bytes);
	}
}
