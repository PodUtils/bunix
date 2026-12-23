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
//   pack  only the clusters with data, compressed (pack.ts).

import { DiskExistsError } from "./backend.ts";
import { CkptRefs } from "./ckpt.ts";
import type { FormatOptions, SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, DATA, HEADER, LZ4, RAW, UNIT_BITS, popcount, putRecord } from "./format.ts";
import { END, ImageReader, PACK_SEED, packHead } from "./pack.ts";
import type { Point } from "./super.ts";

/** Bytes in one piece of the output. */
const PIECE = 262144;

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

/** Seal the disk, hold its segments, and take its map, compressed: later checkpoints write over the file. */
function moment(d: SegDisk, o: ExportOptions): Promise<CkptRefs> {
	const k = d.keeper;
	// The page can save the disk also when the host is full. No request of the guest runs during this step.
	return k.urgent(() => {
		const point = d.seal();
		k.checkpointNow();
		const map = new CkptRefs(k.store, k.files.ckpts[k.ckpt.slot]!);
		// Not before: until here the collector can make space for this step.
		k.holds++;
		o.onPoint?.(point);
		return map;
	});
}

/** The clusters of this moment, in order. */
async function* clusters(d: SegDisk, o: ExportOptions): AsyncGenerator<{ c: number; refs: Ref[] }> {
	const k = d.keeper, map = await moment(d, o);
	try {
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
		first = packHead(codec, codec.buffers[2]!, { point, size: d.size, identity: d.super.identity, blocks: s.map.blocks });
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

// --- import ---------------------------------------------------------------------

export interface ImportOptions extends Partial<Omit<FormatOptions, "parent" | "fill">> {
	/** Bytes of the image that are complete. */
	onProgress?: (done: number) => void;
}

/**
 * Make a new disk from an image: a pack, or a raw image, whose size must be
 * given in `size`. It gets its own id, and the point of a pack becomes its
 * parent. It never goes over a complete disk: an image can be damaged at its
 * end. If the import does not finish, the files have no disk. A full host is
 * an error here, not a wait. home.ts puts the new disk in the place of an old
 * one.
 */
export async function importDisk(d: SegDisk, stream: ReadableStream<Uint8Array>, o: ImportOptions = {}): Promise<void> {
	const { onProgress, ...f } = o, p = new ImageReader(stream);
	try {
		if (d.complete) throw new DiskExistsError(`${d.name}: an import needs a new disk`);
		const head = await p.head();
		if (head) {
			await d.format({ ...f, size: Math.max(f.size ?? 0, head.size), identity: f.identity ?? head.identity, parent: head.point, fill: async () => {
				for await (const { c, mask, data } of p.clusters(head)) {
					for (let b = 0, at = 0; b < CLUSTER_BLOCKS; b++) {
						if (!(mask >> b & 1)) continue;
						let e = b;
						while (mask >> e & 1) e++;
						await d.write(c * CLUSTER + b * BLOCK, [data.subarray(at, at + (e - b) * BLOCK)]);
						at += (e - b) * BLOCK;
						b = e;
					}
					onProgress?.(p.bytes);
				}
			} });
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
