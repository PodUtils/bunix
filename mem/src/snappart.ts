// SPDX-License-Identifier: 0BSD
// One of the two files of a saved machine: its heads and its frames.
// snapfile.ts has the format and the rules.

import type { Codec } from "./codec.ts";
import { FRAME_HEAD, PAGE, RAW_BYTES } from "./codec.ts";
import { readFull, writeFull, type SyncFile } from "./files.ts";

const SLOT = 4096;
/** Where the frames start. */
export const DATA = 2 * SLOT;
const MAGIC = "BXSNAP\r\n", VERSION = 2, HEAD = 32;
const FRAME_MAGIC = 0x46585342;
export const PAGES = RAW_BYTES / PAGE;
/** Frame flags: the payload is not compressed; the pages of the frame are zero, and there is no payload. */
const STORED = 1, ZERO = 2;

const enc = new TextEncoder(), dec = new TextDecoder();

export interface Part {
	at: number;
	frames: number;
	/** The end of the frames. */
	end: number;
}

export interface Head {
	seq: number;
	/** "" for a file without a snapshot. */
	epoch: string;
	parts: Part[];
	/** Where the meta block starts. */
	meta: number;
	metaBytes: number;
	metaHash: string;
}

/** Collects pages in raw, and writes a frame when it is full. */
export class Frames {
	readonly runs = new Uint32Array(PAGES * 2);
	fill = 0;
	nr = 0;
	pages = 0;
	#put: (f: Frames) => void;
	constructor(put: (f: Frames) => void) {
		this.#put = put;
	}
	/** Page `p` is at the end of raw. Pages come in their order. */
	add(p: number): boolean {
		const { runs } = this;
		if (this.nr && runs[this.nr * 2 - 2]! + runs[this.nr * 2 - 1]! === p) runs[this.nr * 2 - 1]!++;
		else {
			runs[this.nr * 2] = p;
			runs[this.nr++ * 2 + 1] = 1;
		}
		this.fill++;
		const full = this.fill === PAGES;
		if (full) this.flush();
		return full;
	}
	flush(): void {
		if (!this.fill) return;
		this.#put(this);
		this.pages += this.fill;
		this.fill = this.nr = 0;
	}
}

/** One of the two files. */
export class SnapPart {
	readonly codec: Codec;
	readonly f: SyncFile;
	head: Head | null = null;
	/** The slot of `head`. */
	#slot = 1;
	/** The largest number in the file. */
	seq = 0;
	/** Something else than this program can read is in the file. */
	foreign = false;

	constructor(file: SyncFile, codec: Codec) {
		this.f = file;
		this.codec = codec;
		const found = [0, 1].flatMap((slot) => {
			const h = this.#readHead(slot);
			return h ? [{ slot, h }] : [];
		}).sort((a, b) => b.h.seq - a.h.seq);
		this.seq = found[0]?.h.seq ?? 0;
		// The older head is good too: a save never goes over what it names. It counts when the meta block of the newer one is damaged.
		for (const { slot, h } of [...found.filter(({ h }) => !h.epoch || this.#metaOf(h) !== null), ...found].slice(0, 1)) [this.head, this.#slot] = [h, slot];
	}

	get present(): boolean {
		return !!this.head?.epoch;
	}

	/** The meta block, or null if there is no snapshot or the block is damaged. */
	meta(): string | null {
		return this.head?.epoch ? this.#metaOf(this.head) : null;
	}

	#metaOf(h: Head): string | null {
		const b = new Uint8Array(h.metaBytes);
		return readFull(this.f, b, h.meta) && this.metaHash(h.epoch, b) === h.metaHash ? dec.decode(b) : null;
	}

	metaHash(epoch: string, m: Uint8Array): string {
		return this.codec.hash(m, this.codec.hash(enc.encode(epoch))).toString(16);
	}

	/** The seed of frame `i`. It uses the frame buffer, because raw holds the pages. */
	#seed(epoch: string, i: number): bigint {
		const s = enc.encode(`${epoch} ${i}`);
		this.codec.frame.set(s);
		return this.codec.hashFrame(0, s.length, 0n);
	}

	/** Write the pages of raw, or a list of zero pages, with their runs. Returns the size in the file. */
	put(at: number, epoch: string, i: number, { fill, nr, runs }: Frames, zero = false): number {
		const { codec } = this, { frame } = codec, len = zero ? 0 : fill * PAGE, seed = this.#seed(epoch, i);
		let clen = zero ? 0 : codec.compress(len), flags = zero ? ZERO : 0;
		if (clen >= len && !zero) {
			frame.set(codec.raw.subarray(0, len), FRAME_HEAD);
			clen = len;
			flags = STORED;
		}
		const dv = new DataView(frame.buffer, frame.byteOffset, FRAME_HEAD);
		frame.fill(0, 0, FRAME_HEAD);
		[FRAME_MAGIC, len, clen, nr, i, flags].forEach((v, k) => dv.setUint32(k * 4, v, true));
		for (let k = 0; k < nr * 2; k++) dv.setUint32(32 + k * 4, runs[k]!, true);
		dv.setBigUint64(24, codec.hashFrame(0, FRAME_HEAD + clen, seed), true);
		writeFull(this.f, frame.subarray(0, FRAME_HEAD + clen), at);
		return FRAME_HEAD + clen;
	}

	/** Read the frame at `at` into the frame buffer and check it. */
	read(at: number, h: Head, i: number, dv: DataView): { size: number; nr: number; len: number; clen: number; flags: number } {
		const { codec } = this, { frame } = codec;
		const bad = (why: string) => new Error(`snapshot: frame ${i} is damaged (${why})`);
		const seed = this.#seed(h.epoch, i);
		if (!readFull(this.f, frame.subarray(0, FRAME_HEAD), at)) throw bad("short");
		const len = dv.getUint32(4, true), clen = dv.getUint32(8, true), nr = dv.getUint32(12, true), flags = dv.getUint32(20, true);
		if (dv.getUint32(0, true) !== FRAME_MAGIC || dv.getUint32(16, true) !== i || len > RAW_BYTES || len % PAGE || nr > PAGES || clen > len || flags > ZERO) throw bad("head");
		if (!readFull(this.f, frame.subarray(FRAME_HEAD, FRAME_HEAD + clen), at + FRAME_HEAD)) throw bad("short");
		const sum = dv.getBigUint64(24, true);
		dv.setBigUint64(24, 0n, true);
		if (codec.hashFrame(0, FRAME_HEAD + clen, seed) !== sum) throw bad("hash");
		return { size: FRAME_HEAD + clen, nr, len, clen, flags };
	}

	/** Read the frame at `at`, check it, and decompress it into raw. */
	get(at: number, h: Head, i: number, dv: DataView): { size: number; nr: number; zero: boolean } {
		const { codec } = this, { size, nr, len, clen, flags } = this.read(at, h, i, dv), zero = flags === ZERO;
		if (flags === STORED) codec.raw.set(codec.frame.subarray(FRAME_HEAD, FRAME_HEAD + clen));
		else if (!zero && codec.decompress(clen) !== len) throw new Error(`snapshot: frame ${i} is damaged (length)`);
		let pages = 0;
		for (let r = 0; r < nr; r++) pages += dv.getUint32(36 + r * 8, true);
		if (!zero && pages * PAGE !== len) throw new Error(`snapshot: frame ${i} is damaged (runs)`);
		return { size, nr, zero };
	}

	/** Forget the snapshot, durably, and give its space back. */
	empty(seq: number): void {
		if (this.present) this.write({ seq, epoch: "", parts: [], meta: DATA, metaBytes: 0, metaHash: "" });
		if (this.f.getSize() > DATA) this.f.truncate(DATA);
		this.foreign = false;
	}

	#hash(head: Uint8Array, json: Uint8Array): bigint {
		return this.codec.hash(json, this.codec.hash(head.subarray(8, 24)));
	}

	#readHead(slot: number): Head | null {
		const buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer);
		if (!readFull(this.f, buf, slot * SLOT)) return null;
		if (dec.decode(buf.subarray(0, 8)) !== MAGIC) {
			this.foreign ||= buf.subarray(0, 8).some((x) => x);
			return null;
		}
		const len = dv.getUint32(16, true), json = buf.subarray(HEAD, HEAD + len);
		if (len > SLOT - HEAD || this.#hash(buf, json) !== dv.getBigUint64(24, true)) return null;
		if (dv.getUint32(8, true) !== VERSION || dv.getUint32(12, true)) {
			this.foreign = true;
			return null;
		}
		return JSON.parse(dec.decode(json)) as Head;
	}

	/** Durable when it returns. It never goes over the head that counts until then. */
	write(h: Head): void {
		const json = enc.encode(JSON.stringify(h)), buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer), slot = 1 - this.#slot;
		if (json.length > SLOT - HEAD) throw new Error("snapshot: the head is too long");
		buf.set(enc.encode(MAGIC));
		dv.setUint32(8, VERSION, true);
		dv.setUint32(16, json.length, true);
		buf.set(json, HEAD);
		dv.setBigUint64(24, this.#hash(buf, json), true);
		writeFull(this.f, buf, slot * SLOT);
		this.f.flush();
		[this.head, this.#slot] = [h, slot];
	}
}
