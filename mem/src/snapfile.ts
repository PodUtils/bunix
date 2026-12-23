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
//   3. at a later save, the file that is not current any more is emptied
// Each frame carries an XXH64 that is seeded with the epoch of the file and
// the frame's number. So a head can never accept frames of another save of
// all pages, also when the system wrote the parts in another order. When the
// write of a head fails, nobody knows if it is on the disk. Then the next
// save has all pages, a new epoch and the other file.
//
// The first 32 bytes of a head slot are the same in each version:
//   0 8 bytes magic   8 u32 version   12 u32 features that a reader must know
//   16 u32 length of the JSON   20 zero   24 u64 hash of bytes 8 to 23 and the JSON
// A file of a newer version, or with another magic, is not empty: only
// clear(true) removes it.
//
// Both directions stream: a save reads the guest's memory in place, a load
// writes it in place, and neither holds more than one frame of 256 KiB.

import type { Codec } from "./codec.ts";
import { CodedError } from "./codes.ts";
import { PAGE } from "./codec.ts";
import { openWait, writeFull, type FileDir, type SyncFile } from "./files.ts";
import { DATA, Frames, SnapPart, type Part } from "./snappart.ts";

/** Frames, and pages without a change, between two breaks for the event loop. */
const BATCH = 16, SCAN = 8192;
/** The names of the two files. */
export const FILES = ["snapshot", "snapshot-2"] as const;
/** With more parts than this, or with changes of more than half of the first part, all pages are saved again. */
const MOST_PARTS = 24;
/** The browser needs some time until the name of a new file survives a power cut. Until then the file before it stays. */
const NAMES_MS = 60_000;

const enc = new TextEncoder();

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

export class SnapFile {
	readonly codec: Codec;
	#files: SnapPart[];
	/** The file with the newest snapshot. */
	#cur: SnapPart;
	/** The hash of each page in the current snapshot, 0 for a page that it does not have. Null: not known, before load(). */
	#known: BigUint64Array | null = null;
	/** The number of the last head that was written, or that a write tried. */
	#seq: number;
	/** Counts the saves, so that a load does not change what a later save knows. */
	#saves = 0;
	readonly #opened = performance.now();

	private constructor(files: SyncFile[], codec: Codec) {
		this.codec = codec;
		this.#files = files.map((f) => new SnapPart(f, codec));
		this.#cur = this.#newest();
		this.#seq = Math.max(...this.#files.map((f) => f.seq));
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
		return this.#files.filter((f) => f.present).sort((a, b) => b.head!.seq - a.head!.seq).find((f) => f.meta() !== null) ?? this.#files.find((f) => f.present) ?? this.#files.find((f) => !f.foreign) ?? this.#files[0]!;
	}

	/** Whether there is a complete snapshot (load() checks its frames). */
	get present(): boolean {
		return this.#cur.present;
	}

	/** There is a snapshot that this program cannot read. A newer program made it, or a much older one. */
	get foreign(): boolean {
		return this.#files.some((f) => f.foreign);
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
		if (!quick) this.trim();
		this.#saves++;
		const old = this.#cur.head, known = this.#known?.length === total && old?.epoch ? this.#known : null;
		const [first, ...later] = old?.parts ?? [], changes = later.reduce((n, p) => n + p.end - p.at, 0);
		const base = known && first && later.length < MOST_PARTS && (quick || changes < (first.end - first.at) / 2) ? known : null;
		const to = base ? this.#cur : [this.#files.find((f) => f !== this.#cur)!, this.#cur].find((f) => !f.foreign && (f !== this.#cur || !this.present));
		if (!to) throw new CodedError("snapshot-other-abi", "there is a saved machine that this program cannot read");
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
			// Others use the same buffers in this gap, so no page can wait there.
			out.flush();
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
		// From here until the head is durable, nobody knows which one is on the disk.
		this.#known = null;
		to.write({ seq: ++this.#seq, epoch, parts: base ? [...old!.parts, part] : [part], meta: at, metaBytes: m.length, metaHash: to.metaHash(epoch, m) });
		st.flushMs = performance.now() - t1;
		this.#cur = to;
		this.#known = now;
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
		const file = this.#cur, h = file.head, t0 = performance.now(), { codec } = this, saves = this.#saves;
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
			let at = part.at;
			for (let k = 0; k < part.frames; k++, i++) {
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
			if (at !== part.end) throw new Error("snapshot: a page is missing");
			st.bytes += part.end - part.at;
		}
		if (saves === this.#saves) this.#known = known;
		st.ms = performance.now() - t0;
		return st;
	}

	/**
	 * Read the last save as a load does, and compare each page with the memory
	 * that it came from: with the hashes that save() took. `all`: also the
	 * parts of earlier saves, for a machine that lives on only in the file.
	 */
	async verify(signal?: AbortSignal, all = true): Promise<void> {
		const file = this.#cur, h = file.head, known = this.#known, { codec } = this;
		if (!h?.epoch || file.meta() === null) throw new Error("snapshot: the meta block is damaged");
		const dv = new DataView(codec.frame.buffer, codec.frame.byteOffset, codec.frame.byteLength), first = all ? 0 : h.parts.length - 1;
		const got = known && new BigUint64Array(all ? known.length : 0), wrong = (p: number) => new Error(`snapshot: page ${p} is not the one of the memory`);
		let i = h.parts.slice(0, first).reduce((n, p) => n + p.frames, 0);
		for (const part of h.parts.slice(first)) {
			let at = part.at;
			for (let k = 0; k < part.frames; k++, i++) {
				const { size, nr, zero } = file.get(at, h, i, dv);
				at += size;
				for (let r = 0, from = 0; r < nr && known; r++) {
					const p = dv.getUint32(32 + r * 8, true), c = dv.getUint32(36 + r * 8, true);
					if (p + c > known.length) throw new Error("snapshot: a page is out of order");
					for (let q = 0; q < c; q++) {
						const x = zero ? 0n : codec.hashPage(from + q);
						if (all) got![p + q] = x;
						else if (x !== known[p + q]) throw wrong(p + q);
					}
					from += c;
				}
				if (i % BATCH !== BATCH - 1) continue;
				await breathe();
				signal?.throwIfAborted();
			}
			if (at !== part.end) throw new Error("snapshot: a page is missing");
		}
		if (all && known) for (let p = 0; p < known.length; p++) if (got![p] !== known[p]) throw wrong(p);
	}

	/** Forget the snapshot. It is durable when this returns. `foreign`: also one that this program cannot read. */
	clear(foreign = false): void {
		for (const f of this.#files) if (foreign || !f.foreign) f.empty(++this.#seq);
		this.#known = null;
	}

	/** Give the space of an older snapshot back. */
	trim(): void {
		if (this.present && performance.now() - this.#opened < NAMES_MS) return;
		for (const f of this.#files) if (!f.foreign && (f !== this.#cur || !f.present)) f.empty(++this.#seq);
	}

	close(): void {
		for (const f of this.#files) f.f.close();
	}
}
