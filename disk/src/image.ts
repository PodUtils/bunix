// SPDX-License-Identifier: 0BSD
// Export and import of a disk as a stream. Neither holds the disk in memory.
//
// An export has the state of one point: the disk is sealed at its start, and
// the guest continues to write (moment.ts). All writes that were complete
// before the start are in it, and no later one. The pack says which point it
// is, and the disk that gets it records this point as its parent.
//
// Two formats:
//   raw   all bytes of the disk, as a disk image file has them.
//   pack  only the clusters with data, compressed (pack.ts).

import { CorruptDiskError, DiskExistsError } from "./backend.ts";
import { Codec } from "./codec.ts";
import type { FormatOptions, SegDisk } from "./disk.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, DATA, HEADER, LZ4, MAX_RECORD, RAW, popcount, putRecord } from "./format.ts";
import { momentOf, type Moment, type Source } from "./moment.ts";
import { END, ImageReader, packHead, recordSeed } from "./pack.ts";
import type { Point } from "./super.ts";

/** Bytes in one piece of the output. */
const PIECE = 262144;

/** Where a pack has the blocks of `mask` of cluster `c`: `bytes` bytes at `at` from the start of the pack. */
export interface RecordPlace {
	c: number;
	mask: number;
	at: number;
	bytes: number;
}

export interface ExportOptions {
	format?: "raw" | "pack";
	/** Called when the state of the export is fixed. */
	onPoint?: (p: Point) => void;
	/** Bytes of the disk that are complete, and all bytes. */
	onProgress?: (done: number, all: number) => void;
	/** Called for each record of a pack, in order (pack-file.ts). */
	onRecord?: (r: RecordPlace) => void;
}

// --- export ---------------------------------------------------------------------

export function exportDisk(d: SegDisk | Source, o: ExportOptions = {}): ReadableStream<Uint8Array<ArrayBuffer>> {
	const parts = exportParts(d, o);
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

async function* exportParts(d: SegDisk | Source, o: ExportOptions): AsyncGenerator<Uint8Array<ArrayBuffer>> {
	const m = await ("moment" in d ? d.moment() : momentOf(d));
	try {
		o.onPoint?.(m.point);
		yield* o.format === "raw" ? rawParts(m, o) : packParts(m, o);
	} finally {
		m.end();
	}
}

async function* rawParts(m: Moment, o: ExportOptions): AsyncGenerator<Uint8Array<ArrayBuffer>> {
	const { size } = m;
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
	for await (const { c, mask, data } of m.clusters()) {
		yield* zeros(c * CLUSTER);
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

async function* packParts(m: Moment, o: ExportOptions): AsyncGenerator<Uint8Array<ArrayBuffer>> {
	const codec = new Codec([CLUSTER, MAX_RECORD]), [inBuf, io] = codec.buffers as [number, number], all = m.blocks * BLOCK;
	const first = packHead(codec, io, { point: m.point, size: m.size, identity: m.identity, blocks: m.blocks });
	yield first;
	const seed = recordSeed(first);
	let piece = new Uint8Array(PIECE), n = 0, count = 0, done = 0, at = first.length;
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
	for await (const { c, mask, data } of m.clusters()) {
		const len = data.length;
		codec.u8.set(data, inBuf);
		let length = codec.compress(inBuf, len, io + HEADER, len - 1), kind = LZ4;
		if (!length) {
			codec.u8.copyWithin(io + HEADER, inBuf, inBuf + len);
			length = len;
			kind = RAW;
		}
		const bytes = putRecord(codec, io, { type: DATA, codec: kind, epoch: 0, seq: count++, mask, length, where: c, arg: 0 }, seed), full = put(bytes);
		o.onRecord?.({ c, mask, at, bytes });
		at += bytes;
		if (full) yield full;
		done += len;
		o.onProgress?.(done, all);
	}
	const full = put(putRecord(codec, io, { type: END, codec: RAW, epoch: 0, seq: count, mask: 0, length: 0, where: 0, arg: count }, seed));
	if (full) yield full;
	yield piece.subarray(0, n);
}

// --- import ---------------------------------------------------------------------

export interface ImportOptions extends Partial<Omit<FormatOptions, "parent" | "fill">> {
	/** Bytes of the image that are complete. */
	onProgress?: (done: number) => void;
	/** Bytes of a raw image, if the disk becomes larger than it. A raw image has no end that shows if it is complete. */
	raw?: number;
}

/**
 * Make a new disk from an image: a pack, or a raw image, whose size must be
 * given in `size` (`raw` if the disk is larger). It gets its own id, and the point of a pack becomes its
 * parent. It never goes over a complete disk: an image can be damaged at its
 * end. If the import does not finish, the files have no disk. A full host is
 * an error here, not a wait. home.ts puts the new disk in the place of an old
 * one.
 */
export async function importDisk(d: SegDisk, stream: ReadableStream<Uint8Array>, o: ImportOptions = {}): Promise<void> {
	const { onProgress, raw, ...f } = o, p = new ImageReader(stream);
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
				if (!b.length) {
					const all = raw ?? d.size;
					if (at !== all) throw new CorruptDiskError(`the image is not complete: ${at} of ${all} bytes`);
					return;
				}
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
