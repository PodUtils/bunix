// SPDX-License-Identifier: 0BSD
// The saved machine: the pages in use, compressed, and the host state that
// belongs to them. It is in two files, and a save never writes over the one
// before it. So a cut at any moment leaves the old save or the new one.
//
// One file:
// 0   head slot A   4096  head slot B   8192  parts, each with frames; then the meta block
//
// The first part has all pages. A later part has only what changed since the
// part before it: new pages, and pages that are free or zero now. So most
// saves write some MB. A save with all pages goes to the other file.
//
// save() writes in this order, and that order is the whole safety rule:
//   1. the frames and the meta block, after all that the current head names
//      or in the other file, then flush
//   2. a head that names them, with a larger number, then flush
//   3. after a save of all pages: the old file is emptied
// Each frame carries an XXH64 that is seeded with the epoch of the file and
// the frame's number. So a head can never accept frames of another save of
// all pages, also when the system wrote the parts in another order.
//
// Both directions stream: a save reads the guest's memory in place, a load
// writes it in place, and neither holds more than one frame of 256 KiB.

import type { Codec } from "./codec.ts";
import { FRAME_HEAD, PAGE, RAW_BYTES } from "./codec.ts";
import { openWait, readFull, writeFull, type FileDir, type SyncFile } from "./files.ts";

const SLOT = 4096;
const DATA = 2 * SLOT;
const MAGIC = "BXSNAPH2";
const FRAME_MAGIC = 0x46585342;
const PAGES = RAW_BYTES / PAGE;
/** Frame flags: the payload is not compressed; the pages of the frame are zero, and there is no payload. */
const STORED = 1, ZERO = 2;
/** Frames, and pages without a change, between two breaks for the event loop. */
const BATCH = 16, SCAN = 8192;
/** The names of the two files. */
export const FILES = ["snapshot", "snapshot-2"] as const;
/** With more parts than this, or with changes of more than half of the first part, all pages are saved again. */
const MOST_PARTS = 24;

const enc = new TextEncoder(), dec = new TextDecoder();

interface Part {
	at: number;
	frames: number;
	/** The end of the frames. */
	end: number;
}

interface Head {
	seq: number;
	/** "" for a file without a snapshot. */
	epoch: string;
	parts: Part[];
	/** Where the meta block starts. */
	meta: number;
	metaBytes: number;
	metaHash: string;
}

export interface SaveStats {
	/** Pages written, and pages left out because they are free, zero, or as in the save before. */
	pages: number;
	freePages: number;
	zeroPages: number;
	samePages: number;
	/** Bytes written. */
	bytes: number;
	/** Bytes of the whole save. */
	size: number;
	ms: number;
	flushMs: number;
}

export interface LoadStats {
	pages: number;
	bytes: number;
	ms: number;
}

export interface SaveOptions {
	/** Stops the save. The one before it is as it was. */
	signal?: AbortSignal;
	/** There is little time: write only the changes if that is possible at all, and leave the cleaning for later. */
	quick?: boolean;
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

/** Collects pages in raw, and writes a frame when it is full. */
class Frames {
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
class SnapPart {
	readonly codec: Codec;
	readonly f: SyncFile;
	head: Head | null = null;

	constructor(file: SyncFile, codec: Codec) {
		this.f = file;
		this.codec = codec;
		for (const at of [0, SLOT]) {
			const h = this.#readHead(at);
			if (h && h.seq > (this.head?.seq ?? -1)) this.head = h;
		}
	}

	get present(): boolean {
		return !!this.head?.epoch;
	}

	/** The meta block, or null if there is no snapshot or the block is damaged. */
	meta(): string | null {
		const h = this.head;
		if (!h?.epoch) return null;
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
	empty(): void {
		if (this.present) this.write({ seq: this.head!.seq + 1, epoch: "", parts: [], meta: DATA, metaBytes: 0, metaHash: "" });
		if (this.f.getSize() > DATA) this.f.truncate(DATA);
	}

	#readHead(at: number): Head | null {
		const buf = new Uint8Array(SLOT);
		if (!readFull(this.f, buf, at) || dec.decode(buf.subarray(0, 8)) !== MAGIC) return null;
		const dv = new DataView(buf.buffer), len = dv.getUint32(8, true);
		if (len > SLOT - 24 || this.codec.hash(buf.subarray(24, 24 + len)) !== dv.getBigUint64(16, true)) return null;
		return JSON.parse(dec.decode(buf.subarray(24, 24 + len))) as Head;
	}

	/** Durable when it returns. The slots are used in turn, so the head before this one stays correct until then. */
	write(h: Head): void {
		const json = enc.encode(JSON.stringify(h)), buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer);
		if (json.length > SLOT - 24) throw new Error("snapshot: the head is too long");
		buf.set(enc.encode(MAGIC));
		dv.setUint32(8, json.length, true);
		buf.set(json, 24);
		dv.setBigUint64(16, this.codec.hash(json), true);
		writeFull(this.f, buf, (h.seq & 1) * SLOT);
		this.f.flush();
		this.head = h;
	}
}

export class SnapFile {
	readonly codec: Codec;
	#files: SnapPart[];
	/** The file with the newest snapshot. */
	#cur: SnapPart;
	/** The hash of each page in the current snapshot, 0 for a page that it does not have. Null: not known, before load(). */
	#known: BigUint64Array | null = null;

	private constructor(files: SyncFile[], codec: Codec) {
		this.codec = codec;
		this.#files = files.map((f) => new SnapPart(f, codec));
		this.#cur = this.#newest();
	}

	/** Open the files of a machine, and wait for a worker that just ended. */
	static async open(dir: FileDir, codec: Codec, waitMs?: number): Promise<SnapFile> {
		const open: SyncFile[] = [];
		try {
			for (const n of FILES) open.push(await openWait(dir, n, waitMs));
			return new SnapFile(open, codec);
		} catch (e) {
			for (const f of open) f.close();
			throw e;
		}
	}

	/** The newest file whose meta block is correct, or the first one. */
	#newest(): SnapPart {
		return this.#files.filter((f) => f.present).sort((a, b) => b.head!.seq - a.head!.seq).find((f) => f.meta() !== null) ?? this.#files.find((f) => f.present) ?? this.#files[0]!;
	}

	/** Whether there is a complete snapshot (load() checks its frames). */
	get present(): boolean {
		return this.#cur.present;
	}

	/** The meta block, or null if there is no snapshot or the block is damaged. */
	meta<T>(): T | null {
		const m = this.#cur.meta();
		return m === null ? null : JSON.parse(m) as T;
	}

	/**
	 * Save `mem` without the pages that `free` marks (one bit for each page,
	 * the lowest bit first). `mem` must not change until this resolves. If it
	 * rejects, the snapshot before it is as it was.
	 */
	async save(mem: Uint8Array, free: Uint8Array | undefined, meta: unknown, { signal, quick = false }: SaveOptions = {}): Promise<SaveStats> {
		const t0 = performance.now(), { codec } = this, { raw } = codec, total = mem.byteLength / PAGE;
		if (mem.byteLength % PAGE) throw new Error("snapshot: the memory is not whole pages");
		const old = this.#cur.head, known = this.#known?.length === total && old?.epoch ? this.#known : null;
		const [first, ...later] = old?.parts ?? [], changes = later.reduce((n, p) => n + p.end - p.at, 0);
		const base = known && first && later.length < MOST_PARTS && (quick || changes < (first.end - first.at) / 2) ? known : null;
		const to = base || !this.present ? this.#cur : this.#files.find((f) => f !== this.#cur)!;
		const epoch = base ? old!.epoch : randomId(), start = base ? old!.meta + old!.metaBytes : DATA;
		let frames = base ? old!.parts.reduce((n, p) => n + p.frames, 0) : 0, at = start;
		const begun = frames, st: SaveStats = { pages: 0, freePages: 0, zeroPages: 0, samePages: 0, bytes: 0, size: 0, ms: 0, flushMs: 0 };
		const now = base ? base.slice() : new BigUint64Array(total);
		const out = new Frames((f) => void (at += to.put(at, epoch, frames++, f)));
		const gone: number[] = [];
		const absent = (p: number) => {
			if (base?.[p]) gone.push(p);
			now[p] = 0n;
		};
		for (let p = 0, last = 0; p < total; p++) {
			if (free && free[p >> 3]! & (1 << (p & 7))) {
				st.freePages++;
				absent(p);
				continue;
			}
			raw.set(mem.subarray(p * PAGE, (p + 1) * PAGE), out.fill * PAGE);
			if (codec.zeroPage(out.fill)) {
				st.zeroPages++;
				absent(p);
				continue;
			}
			const h = codec.hashPage(out.fill);
			if (base?.[p] === h) {
				st.samePages++;
				if (p - last < SCAN) continue;
			} else {
				now[p] = h;
				if (!out.add(p) || (frames - begun) % BATCH) continue;
			}
			last = p;
			await breathe();
			signal?.throwIfAborted();
		}
		out.flush();
		st.pages = out.pages;
		const zero = new Frames((f) => void (at += to.put(at, epoch, frames++, f, true)));
		for (const p of gone) zero.add(p);
		zero.flush();
		const m = enc.encode(JSON.stringify(meta)), part: Part = { at: start, frames: frames - begun, end: at };
		writeFull(to.f, m, at);
		const t1 = performance.now();
		to.f.flush();
		signal?.throwIfAborted();
		let seq = Math.max(...this.#files.map((f) => f.head?.seq ?? 0)) + 1;
		// Never over the slot of the head that counts now.
		if (to.present && (seq ^ to.head!.seq) % 2 === 0) seq++;
		to.write({ seq, epoch, parts: base ? [...old!.parts, part] : [part], meta: at, metaBytes: m.length, metaHash: to.metaHash(epoch, m) });
		st.flushMs = performance.now() - t1;
		this.#cur = to;
		this.#known = now;
		if (!quick) this.trim();
		st.bytes = at + m.length - start;
		st.size = at + m.length;
		st.ms = performance.now() - t0;
		return st;
	}

	/**
	 * Write the saved pages into `dst`, which is zero from `usedEnd` on, and
	 * clear the pages below it that the snapshot does not have. Throws if a
	 * frame is damaged: `dst` is then not usable.
	 */
	async load(dst: Uint8Array, usedEnd: number): Promise<LoadStats> {
		const file = this.#cur, h = file.head, t0 = performance.now(), { codec } = this;
		if (!h?.epoch) throw new Error("snapshot: the file has none");
		const st: LoadStats = { pages: 0, bytes: 0, ms: 0 }, total = dst.byteLength / PAGE, known = new BigUint64Array(total);
		const dirty = Math.min(Math.ceil(usedEnd / PAGE), total);
		const dv = new DataView(codec.frame.buffer, codec.frame.byteOffset, codec.frame.byteLength);
		let i = 0;
		for (const [n, part] of h.parts.entries()) {
			// Pages below `next` are done. The runs are in the order of the pages, in each list of a part.
			let next = 0, zeros = false;
			const clearTo = (p: number) => {
				const to = Math.min(p, dirty);
				if (!n && next < to) dst.fill(0, next * PAGE, to * PAGE);
			};
			for (let k = 0, at = part.at; k < part.frames; k++, i++) {
				const { size, nr, zero } = file.get(at, h, i, dv);
				at += size;
				if (zero && !zeros) next = 0;
				zeros = zero;
				for (let r = 0, from = 0; r < nr; r++) {
					const p = dv.getUint32(32 + r * 8, true), c = dv.getUint32(36 + r * 8, true);
					if (p < next || p + c > total) throw new Error("snapshot: a page is out of order");
					if (zero) {
						dst.fill(0, p * PAGE, (p + c) * PAGE);
						known.fill(0n, p, p + c);
					} else {
						clearTo(p);
						dst.set(codec.raw.subarray(from * PAGE, (from + c) * PAGE), p * PAGE);
						for (let q = 0; q < c; q++) known[p + q] = codec.hashPage(from + q);
						from += c;
						st.pages += c;
					}
					next = p + c;
				}
				if (i % BATCH === BATCH - 1) await breathe();
			}
			clearTo(dirty);
			st.bytes += part.end - part.at;
		}
		this.#known = known;
		st.ms = performance.now() - t0;
		return st;
	}

	/** Read the frames and compare their checksums: all of them, or only those of the last save. Throws if one is damaged. */
	async verify(signal?: AbortSignal, all = true): Promise<void> {
		const file = this.#cur, h = file.head;
		if (!h?.epoch || file.meta() === null) throw new Error("snapshot: the meta block is damaged");
		const dv = new DataView(this.codec.frame.buffer, this.codec.frame.byteOffset, this.codec.frame.byteLength);
		let i = 0;
		for (const part of h.parts) {
			if (!all && part !== h.parts.at(-1)) {
				i += part.frames;
				continue;
			}
			for (let k = 0, at = part.at; k < part.frames; k++, i++) {
				at += file.read(at, h, i, dv).size;
				if (i % BATCH !== BATCH - 1) continue;
				await breathe();
				signal?.throwIfAborted();
			}
		}
	}

	/** Forget the snapshot. It is durable when this returns. */
	clear(): void {
		for (const f of this.#files) f.empty();
		this.#known = null;
	}

	/** Give the space of an older snapshot back. */
	trim(): void {
		for (const f of this.#files) if (f !== this.#cur || !f.present) f.empty();
	}

	close(): void {
		for (const f of this.#files) f.f.close();
	}
}
