// SPDX-License-Identifier: 0BSD
// The frames of a saved machine: up to 64 pages each, compressed, with the
// numbers of the pages and a checksum.
//
// A page goes from the guest's memory into codec.raw, and from there into a
// frame in the file. Nothing else runs between the two (Frames.flush is
// called before each break), and no other part has this codec. So the
// checksum is always one of the guest's own bytes.
//
// A frame:
//   0 u32 magic   4 u32 bytes of the pages   8 u32 bytes of the payload
//  12 u32 runs   16 u32 number in its part   20 u32 flags
//  24 u64 XXH64 of the frame with this field as zero, seeded with the part
//  32 runs of [first page, pages]   544 payload

import type { Codec } from "./codec.ts";
import { FRAME_HEAD, PAGE, RAW_BYTES } from "./codec.ts";
import { readSnapshot, writeFull, type SyncFile } from "./files.ts";
import type { Part } from "./snaphead.ts";

const FRAME_MAGIC = 0x46585342;
export const PAGES = RAW_BYTES / PAGE;
/** Flags: the payload is not compressed; the pages of the frame are zero, and there is no payload. No other bit is known. */
const STORED = 1, ZERO = 2;

const enc = new TextEncoder();

/** The checksum of a frame starts from its part and its number. */
const seedOf = (codec: Codec, part: string, i: number) => codec.hash(enc.encode(`${part} ${i}`));

/** Writes pages into a part. */
export class FrameWriter {
	readonly part: Part;
	pages = 0;
	readonly #f: SyncFile;
	readonly #codec: Codec;
	readonly #zero: boolean;
	readonly #runs = new Uint32Array(PAGES * 2);
	#nr = 0;
	/** Pages in raw that are not in the file yet. */
	fill = 0;

	/** `zero`: the pages are zero, and only their numbers are written. */
	constructor(f: SyncFile, codec: Codec, part: Part, zero = false) {
		this.#f = f;
		this.#codec = codec;
		this.part = part;
		this.#zero = zero;
	}

	/** Page `p` is at the end of raw. The pages come in their order. True: they went to the file. */
	add(p: number): boolean {
		const r = this.#runs;
		let last = this.#nr * 2 - 2;
		if (last >= 0 && r[last]! + r[last + 1]! === p) r[last + 1]!++;
		else {
			if (this.#nr === PAGES) this.flush();
			last = this.#nr++ * 2;
			r[last] = p;
			r[last + 1] = 1;
		}
		// Zero pages take no room in raw, so only the list of runs is a limit for them.
		if (++this.fill < PAGES || this.#zero) return false;
		this.flush();
		return true;
	}

	flush(): void {
		if (!this.fill) return;
		const { part } = this, { frame, raw } = this.#codec, len = this.#zero ? 0 : this.fill * PAGE;
		let clen = 0, flags = this.#zero ? ZERO : 0;
		if (len) {
			clen = this.#codec.compress(len);
			if (clen >= len) {
				frame.set(raw.subarray(0, len), FRAME_HEAD);
				clen = len;
				flags = STORED;
			}
		}
		const dv = new DataView(frame.buffer, frame.byteOffset, FRAME_HEAD), nr = this.#nr, i = part.frames;
		frame.fill(0, 0, FRAME_HEAD);
		[FRAME_MAGIC, len, clen, nr, i, flags].forEach((v, k) => dv.setUint32(k * 4, v, true));
		for (let k = 0; k < nr * 2; k++) dv.setUint32(32 + k * 4, this.#runs[k]!, true);
		dv.setBigUint64(24, this.#codec.hashFrame(0, FRAME_HEAD + clen, seedOf(this.#codec, part.id, i)), true);
		writeFull(this.#f, frame.subarray(0, FRAME_HEAD + clen), part.end);
		part.end += FRAME_HEAD + clen;
		part.frames++;
		this.pages += this.fill;
		this.fill = this.#nr = 0;
	}
}

export interface Run {
	/** The first page, and the number of pages. */
	page: number;
	count: number;
	/** The place of the first page in raw, in pages; -1: the pages are zero. */
	from: number;
}

/** Time inside file reads and inside unpacking in ms. */
export interface FrameTimes {
	readMs: number;
	unpackMs: number;
}

/**
 * Reads the frames of `part` in their order, each into raw, and checks them.
 * raw is good until the next one.
 */
export function* readFrames(f: SyncFile, codec: Codec, part: Part, total: number, times?: FrameTimes): Generator<Run[], void, void> {
	const { frame } = codec, dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
	const read = (dst: Uint8Array, at: number) => {
		const start = times ? performance.now() : 0;
		const ok = readSnapshot(f, dst, at);
		if (times) times.readMs += performance.now() - start;
		return ok;
	};
	let at = part.at, zeros = false, next = 0;
	const readFrame = (i: number) => {
		if (at + FRAME_HEAD > part.end || !read(frame.subarray(0, FRAME_HEAD), at)) return "short";
		const [magic, len, clen, nr, num, flags] = [0, 4, 8, 12, 16, 20].map((o) => dv.getUint32(o, true)) as [number, number, number, number, number, number];
		if (magic !== FRAME_MAGIC || num !== i || len > RAW_BYTES || len % PAGE || !nr || nr > PAGES || flags > ZERO) return "head";
		if (flags === ZERO ? len || clen : !len || (flags === STORED ? clen !== len : clen >= len)) return "sizes";
		if (at + FRAME_HEAD + clen > part.end || !read(frame.subarray(FRAME_HEAD, FRAME_HEAD + clen), at + FRAME_HEAD)) return "short";
		const sum = dv.getBigUint64(24, true), seed = seedOf(codec, part.id, i);
		dv.setBigUint64(24, 0n, true);
		if (codec.hashFrame(0, FRAME_HEAD + clen, seed) !== sum) return "hash";
		return { len, clen, nr, flags };
	};
	for (let i = 0; i < part.frames; i++) {
		const bad = (why: string) => new Error(`snapshot: frame ${i} of ${part.id.slice(0, 8)} is damaged (${why})`);
		let header = readFrame(i);
		if (typeof header === "string") {
			// Read the same frame again before a failed load can retire the save.
			header = readFrame(i);
			if (typeof header === "string") throw bad(header);
		}
		const { len, clen, nr, flags } = header;
		const zero = flags === ZERO, runs: Run[] = [];
		const start = times ? performance.now() : 0;
		if (flags === STORED) codec.raw.set(frame.subarray(FRAME_HEAD, FRAME_HEAD + clen));
		else if (!zero && codec.decompress(clen) !== len) throw bad("length");
		if (times) times.unpackMs += performance.now() - start;
		// The pages come in their order, and after them the zero pages in theirs.
		if (zero && !zeros) next = 0;
		if (zeros && !zero) throw bad("order");
		zeros = zero;
		let pages = 0;
		for (let r = 0; r < nr; r++) {
			const page = dv.getUint32(32 + r * 8, true), count = dv.getUint32(36 + r * 8, true);
			if (page < next || !count || page + count > total) throw bad("runs");
			runs.push({ page, count, from: zero ? -1 : pages });
			pages += count;
			next = page + count;
		}
		if (!zero && pages * PAGE !== len) throw bad("runs");
		at += FRAME_HEAD + clen;
		yield runs;
	}
	if (at !== part.end) throw new Error("snapshot: a page list is not complete, the file is damaged");
}
