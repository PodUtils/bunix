// SPDX-License-Identifier: 0BSD
// The file that holds one stopped machine: the pages in use, compressed, and
// the host state that belongs to them.
//
// 0      head slot A   4096  head slot B   8192  frames, then the meta block
//
// save() writes in this order, and that order is the whole safety rule:
//   1. a head that says "empty" (so that a cut save is seen at once)
//   2. the frames and the meta block, then flush
//   3. a head that names them, then flush
// Each frame carries an XXH64 that is seeded with the save's epoch and the
// frame's number. So a head can never accept frames of another save, also
// when the system wrote the parts in another order.
//
// Both directions stream: a save reads the guest's memory in place, a load
// writes it in place, and neither holds more than one frame of 256 KiB.

import type { Codec } from "./codec.ts";
import { FRAME_HEAD, PAGE, RAW_BYTES } from "./codec.ts";
import { readFull, writeFull, type SyncFile } from "./files.ts";

const SLOT = 4096;
const DATA = 2 * SLOT;
const MAGIC = "BXSNAPH1";
const FRAME_MAGIC = 0x46585342;
const PAGES = RAW_BYTES / PAGE;
/** Frame flag: the payload is not compressed. */
const STORED = 1;
/** Frames between two breaks for the event loop. */
const BATCH = 16;

const enc = new TextEncoder(), dec = new TextDecoder();

interface Head {
	seq: number;
	/** "" for a file without a snapshot. */
	epoch: string;
	frames: number;
	/** The end of the frames, where the meta block starts. */
	end: number;
	metaBytes: number;
	metaHash: string;
}

export interface SaveStats {
	/** Pages saved, and pages left out because they are free or zero. */
	pages: number;
	freePages: number;
	zeroPages: number;
	/** Bytes of the file. */
	bytes: number;
	ms: number;
	flushMs: number;
}

export interface LoadStats {
	pages: number;
	bytes: number;
	ms: number;
}

/** Let the event loop run: a macrotask without the 4 ms limit of setTimeout. */
export function breathe(): Promise<void> {
	return new Promise((resolve) => {
		const c = new MessageChannel();
		c.port1.onmessage = () => {
			c.port1.close();
			resolve();
		};
		c.port2.postMessage(0);
	});
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

export class SnapFile {
	readonly codec: Codec;
	#f: SyncFile;
	#head: Head | null = null;

	constructor(file: SyncFile, codec: Codec) {
		this.#f = file;
		this.codec = codec;
		for (const at of [0, SLOT]) {
			const h = this.#readHead(at);
			if (h && h.seq > (this.#head?.seq ?? 0)) this.#head = h;
		}
	}

	/** Whether the file names a complete snapshot (load() checks its frames). */
	get present(): boolean {
		return !!this.#head?.epoch;
	}

	/** The number of the last save or clear in this file. */
	get seq(): number {
		return this.#head?.seq ?? 0;
	}

	/** The meta block, or null if there is no snapshot or the block is damaged. */
	meta<T>(): T | null {
		const h = this.#head;
		if (!h?.epoch) return null;
		const b = new Uint8Array(h.metaBytes);
		if (!readFull(this.#f, b, h.end) || this.#metaHash(h.epoch, b) !== h.metaHash) return null;
		return JSON.parse(dec.decode(b)) as T;
	}

	/**
	 * Save `mem` without the pages that `free` marks (one bit for each page,
	 * the lowest bit first). `mem` must not change until this resolves.
	 * `signal` stops it: the file is then without a snapshot.
	 */
	async save(mem: Uint8Array, free: Uint8Array | undefined, meta: unknown, signal?: AbortSignal): Promise<SaveStats> {
		const t0 = performance.now(), { codec } = this, { raw } = codec;
		if (mem.byteLength % PAGE) throw new Error("snapshot: the memory is not whole pages");
		this.clear();
		const epoch = randomId(), total = mem.byteLength / PAGE;
		const st: SaveStats = { pages: 0, freePages: 0, zeroPages: 0, bytes: 0, ms: 0, flushMs: 0 };
		const runs = new Uint32Array(PAGES * 2);
		let at = DATA, frames = 0, fill = 0, nr = 0;
		const put = () => {
			at += this.#putFrame(at, epoch, frames++, fill, runs.subarray(0, nr * 2));
			st.pages += fill;
			fill = nr = 0;
		};
		for (let p = 0; p < total; p++) {
			if (free && free[p >> 3]! & (1 << (p & 7))) {
				st.freePages++;
				continue;
			}
			raw.set(mem.subarray(p * PAGE, (p + 1) * PAGE), fill * PAGE);
			if (codec.zeroPage(fill)) {
				st.zeroPages++;
				continue;
			}
			if (nr && runs[nr * 2 - 2]! + runs[nr * 2 - 1]! === p) runs[nr * 2 - 1]!++;
			else {
				runs[nr * 2] = p;
				runs[nr * 2 + 1] = 1;
				nr++;
			}
			if (++fill < PAGES) continue;
			put();
			if (frames % BATCH === 0) {
				await breathe();
				signal?.throwIfAborted();
			}
		}
		if (fill) put();
		const m = enc.encode(JSON.stringify(meta));
		writeFull(this.#f, m, at);
		const t1 = performance.now();
		this.#f.flush();
		signal?.throwIfAborted();
		this.#writeHead({ seq: this.seq + 1, epoch, frames, end: at, metaBytes: m.length, metaHash: this.#metaHash(epoch, m) });
		st.bytes = at + m.length;
		st.flushMs = performance.now() - t1;
		st.ms = performance.now() - t0;
		return st;
	}

	/**
	 * Write the saved pages into `dst`, which is zero from `usedEnd` on, and
	 * clear the pages below it that the snapshot does not have. Throws if a
	 * frame is damaged: `dst` is then not usable.
	 */
	async load(dst: Uint8Array, usedEnd: number): Promise<LoadStats> {
		const h = this.#head, t0 = performance.now(), { codec } = this;
		if (!h?.epoch) throw new Error("snapshot: the file has none");
		const st: LoadStats = { pages: 0, bytes: 0, ms: 0 };
		const dirty = Math.min(Math.ceil(usedEnd / PAGE), dst.byteLength / PAGE);
		const dv = new DataView(codec.frame.buffer, codec.frame.byteOffset, codec.frame.byteLength);
		// Pages below `next` are done. The runs are in the order of the pages.
		let next = 0, at = DATA;
		const clearTo = (p: number) => {
			const to = Math.min(p, dirty);
			if (next < to) dst.fill(0, next * PAGE, to * PAGE);
		};
		for (let i = 0; i < h.frames; i++) {
			const { size, nr } = this.#getFrame(at, h, i, dv);
			at += size;
			for (let r = 0, from = 0; r < nr; r++) {
				const p = dv.getUint32(32 + r * 8, true), n = dv.getUint32(36 + r * 8, true);
				if (p < next || (p + n) * PAGE > dst.byteLength) throw new Error("snapshot: a page is out of order");
				clearTo(p);
				dst.set(codec.raw.subarray(from * PAGE, (from + n) * PAGE), p * PAGE);
				next = p + n;
				from += n;
				st.pages += n;
			}
			if (i % BATCH === BATCH - 1) await breathe();
		}
		clearTo(dirty);
		st.bytes = at - DATA;
		st.ms = performance.now() - t0;
		return st;
	}

	/** Read every frame and compare its checksum. Throws if one is damaged. */
	async verify(signal?: AbortSignal): Promise<void> {
		const h = this.#head;
		if (!h?.epoch || this.meta() === null) throw new Error("snapshot: the meta block is damaged");
		const dv = new DataView(this.codec.frame.buffer, this.codec.frame.byteOffset, this.codec.frame.byteLength);
		for (let i = 0, at = DATA; i < h.frames; i++) {
			at += this.#readFrame(at, h, i, dv).size;
			if (i % BATCH !== BATCH - 1) continue;
			await breathe();
			signal?.throwIfAborted();
		}
	}

	/** Forget the snapshot. It is durable when this returns. */
	clear(): void {
		if (this.present) this.#writeHead({ seq: this.seq + 1, epoch: "", frames: 0, end: DATA, metaBytes: 0, metaHash: "" });
	}

	/** Give the disk space of a file without a snapshot back. */
	trim(): void {
		if (!this.present && this.#f.getSize() > DATA) this.#f.truncate(DATA);
	}

	close(): void {
		this.#f.close();
	}

	#metaHash(epoch: string, m: Uint8Array): string {
		return this.codec.hash(m, this.codec.hash(enc.encode(epoch))).toString(16);
	}

	/** The seed of frame `i`. It uses the frame buffer, because raw holds the pages. */
	#seed(epoch: string, i: number): bigint {
		const s = enc.encode(`${epoch} ${i}`);
		this.codec.frame.set(s);
		return this.codec.hashFrame(0, s.length, 0n);
	}

	/** Compress `fill` pages of raw and write them with their runs. Returns the size in the file. */
	#putFrame(at: number, epoch: string, i: number, fill: number, runs: Uint32Array): number {
		const { codec } = this, { frame } = codec, len = fill * PAGE;
		const seed = this.#seed(epoch, i);
		let clen = codec.compress(len), flags = 0;
		if (clen >= len) {
			frame.set(codec.raw.subarray(0, len), FRAME_HEAD);
			clen = len;
			flags = STORED;
		}
		const dv = new DataView(frame.buffer, frame.byteOffset, FRAME_HEAD);
		frame.fill(0, 0, FRAME_HEAD);
		dv.setUint32(0, FRAME_MAGIC, true);
		dv.setUint32(4, len, true);
		dv.setUint32(8, clen, true);
		dv.setUint32(12, runs.length / 2, true);
		dv.setUint32(16, i, true);
		dv.setUint32(20, flags, true);
		runs.forEach((v, k) => dv.setUint32(32 + k * 4, v, true));
		dv.setBigUint64(24, codec.hashFrame(0, FRAME_HEAD + clen, seed), true);
		writeFull(this.#f, frame.subarray(0, FRAME_HEAD + clen), at);
		return FRAME_HEAD + clen;
	}

	/** Read the frame at `at` into the frame buffer and check it. */
	#readFrame(at: number, h: Head, i: number, dv: DataView): { size: number; nr: number; len: number; clen: number; flags: number } {
		const { codec } = this, { frame } = codec;
		const bad = (why: string) => new Error(`snapshot: frame ${i} is damaged (${why})`);
		const seed = this.#seed(h.epoch, i);
		if (!readFull(this.#f, frame.subarray(0, FRAME_HEAD), at)) throw bad("short");
		const len = dv.getUint32(4, true), clen = dv.getUint32(8, true), nr = dv.getUint32(12, true), flags = dv.getUint32(20, true);
		if (dv.getUint32(0, true) !== FRAME_MAGIC || dv.getUint32(16, true) !== i || len > RAW_BYTES || len % PAGE || nr > PAGES || clen > len) throw bad("head");
		if (!readFull(this.#f, frame.subarray(FRAME_HEAD, FRAME_HEAD + clen), at + FRAME_HEAD)) throw bad("short");
		const sum = dv.getBigUint64(24, true);
		dv.setBigUint64(24, 0n, true);
		if (codec.hashFrame(0, FRAME_HEAD + clen, seed) !== sum) throw bad("hash");
		return { size: FRAME_HEAD + clen, nr, len, clen, flags };
	}

	/** Read the frame at `at`, check it, and decompress it into raw. */
	#getFrame(at: number, h: Head, i: number, dv: DataView): { size: number; nr: number } {
		const { codec } = this, { size, nr, len, clen, flags } = this.#readFrame(at, h, i, dv);
		if (flags & STORED) codec.raw.set(codec.frame.subarray(FRAME_HEAD, FRAME_HEAD + clen));
		else if (codec.decompress(clen) !== len) throw new Error(`snapshot: frame ${i} is damaged (length)`);
		let pages = 0;
		for (let r = 0; r < nr; r++) pages += dv.getUint32(36 + r * 8, true);
		if (pages * PAGE !== len) throw new Error(`snapshot: frame ${i} is damaged (runs)`);
		return { size, nr };
	}

	#readHead(at: number): Head | null {
		const buf = new Uint8Array(SLOT);
		if (!readFull(this.#f, buf, at) || dec.decode(buf.subarray(0, 8)) !== MAGIC) return null;
		const dv = new DataView(buf.buffer), len = dv.getUint32(8, true);
		if (len > SLOT - 24 || this.codec.hash(buf.subarray(24, 24 + len)) !== dv.getBigUint64(16, true)) return null;
		return JSON.parse(dec.decode(buf.subarray(24, 24 + len))) as Head;
	}

	#writeHead(h: Head): void {
		const json = enc.encode(JSON.stringify(h)), buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer);
		buf.set(enc.encode(MAGIC));
		dv.setUint32(8, json.length, true);
		buf.set(json, 24);
		dv.setBigUint64(16, this.codec.hash(json), true);
		writeFull(this.#f, buf, (h.seq & 1) * SLOT);
		this.#f.flush();
		this.#head = h;
	}
}
