// SPDX-License-Identifier: 0BSD
// The saved machine: the pages in use, compressed, and the host state that
// belongs to them. It is in two files, and a save never writes over the one
// before it. A cut leaves the old save or the new one.
// Two head slots point to a full save and its later changes (snaphead.ts).
// Each part contains page frames followed by its metadata (snapframes.ts).
// A new full save goes to the other file.
// Save order:
//   1. the frames and the meta block, after all that the current head names
//      or in the other file, then flush
//   2. read them back, and compare them with what the guest had
//   3. a head that names them, in a slot that does not count, then flush
//   4. at the next save: the file that does not count any more is emptied
// If step 3 fails, nobody knows if the new head is there. It is then a right
// save or none, because the frames of another try have another id. The next
// save goes to a place where no good save is.
// Two things that a program sees can still be gone after a power cut, so the
// save before them must stay until they are safe:
//   * a head that another worker wrote and did not flush. The file is flushed
//     before anything goes over the other one.
//   * the name of a new file. The first save counts at once, because it
//     survives the end of the browser. When both names are safe
//     (FileDir.syncNames), it gets a new head that says so. The memory of the
//     guest does not go away before that.
//
// The head has the hash of all page hashes, made from the guest's memory at
// the save. A load makes it again from the pages that it wrote. So a mix of
// two saves, or a page that another part of the program changed on its way,
// is never a machine.
//
// Pages are compared by an XXH64, not byte for byte. The chance that a save
// takes a changed page for an old one is about 1e-15.

import type { Codec } from "./codec.ts";
import { PAGE } from "./codec.ts";
import { CodedError, codeOf } from "./codes.ts";
import { openWait, readFull, writeFull, type FileDir, type SyncFile } from "./files.ts";
import type { LoadStats, SaveOptions, SaveStats } from "./snaptypes.ts";
import { FrameWriter, readFrames, type Run } from "./snapframes.ts";
import { breathe } from "./breathe.ts";
import { DATA, readSlot, wipeSlot, writeSlot, type Head, type Part } from "./snaphead.ts";

export type * from "./snaptypes.ts";

/** The names of the two files. */
export const FILES = ["snapshot", "snapshot-2"] as const;
/** With more parts than this, or with changes of more than half of the first part, all pages are saved again. */
const MOST_PARTS = 24;
/** The event loop gets a turn after this time (ms), or after this many pages without a look at the clock. */
const TURN = 8, LOOK = 256;

const enc = new TextEncoder(), dec = new TextDecoder();

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

interface Save {
	f: SyncFile;
	slot: number;
	head: Head;
}

export class SnapFile {
	readonly codec: Codec;
	#storedBytes = 0;
	#files: SyncFile[];
	/** Good heads, the newest first. The first one counts. */
	#saves: Save[] = [];
	/** Files with a save of another form (snaphead.ts). */
	#foreign = new Set<SyncFile>();
	/** The number of the last try of a save. */
	#seq = 0;
	/** The hash of each page in the current save, 0 for a page that is zero. Null: not known, before load(). */
	#known: BigUint64Array | null = null;
	/** The head of a save whose bytes this object has read again, all of them. */
	#proved: Head | null = null;
	/** The last head could not be written for sure. */
	#unsure = false;
	/** This object has made a save. */
	#own = false;
	/** Files whose content is on stable storage, as far as this object did not change it. */
	#flushed = new Set<SyncFile>();
	/** Makes the names of the files safe. */
	#syncNames: () => Promise<void>;
	/** Settles when that ended. True: they are safe. */
	#names: Promise<boolean>;
	/** The wait of all that need the names now. */
	#wait: Promise<boolean> | null = null;
	#named = false;
	#busy = 0;
	#closed = false;
	/** One operation at a time: two would use the same buffers, and the hashes of the wrong save. */
	#queue: Promise<unknown> = Promise.resolve();

	private constructor(files: SyncFile[], codec: Codec, syncNames: () => Promise<void>) {
		this.codec = codec;
		this.#files = files;
		this.#scan();
		this.#measureBytes();
		this.#named = this.#saves.some((s) => s.head.named);
		this.#syncNames = syncNames;
		this.#names = this.#named ? Promise.resolve(true) : this.#name();
	}

	#name(): Promise<boolean> {
		return this.#syncNames().then(() => (this.#named = true), () => false);
	}

	/** Read all heads. */
	#scan(): void {
		this.#saves = [];
		this.#known = null;
		this.#foreign.clear();
		// Some of what it reads can be in the cache of the system only.
		this.#flushed.clear();
		for (const f of this.#files) {
			for (const slot of [0, 1]) {
				const head = readSlot(f, this.codec, slot);
				if (head === "foreign") this.#foreign.add(f);
				if (!head || head === "foreign") continue;
				this.#seq = Math.max(this.#seq, head.seq);
				if (this.#metaOf(f, head) !== null) this.#saves.push({ f, slot, head });
			}
		}
		this.#saves.sort((a, b) => b.head.seq - a.head.seq);
	}

	/** Open the files of a machine, and wait for a worker that just ended. `codec`: for this object alone. */
	static async open(dir: FileDir, codec: Codec, waitMs?: number): Promise<SnapFile> {
		const open: SyncFile[] = [];
		try {
			for (const n of FILES) open.push(await openWait(dir, n, waitMs));
			return new SnapFile(open, codec, async () => {
				if (!dir.syncNames) throw new Error("nobody can make the names of these files safe");
				await dir.syncNames();
			});
		} catch (e) {
			for (const f of open) f.close();
			throw e;
		}
	}

	#serial<T>(fn: () => T | Promise<T>): Promise<T> {
		this.#busy++;
		const p = this.#queue.then(() => {
			if (this.#closed) throw new Error("the files of the saves are closed");
			return fn();
		}).finally(() => { if (!this.#closed) this.#measureBytes(); });
		this.#queue = p.catch(() => {}).then(() => void this.#busy--);
		return p;
	}

	get storedBytes(): number {
		return this.#storedBytes;
	}

	#measureBytes(): void {
		try {
			this.#storedBytes = this.#files.reduce((n, f) => n + f.getSize(), 0);
		} catch {
			// A statistics read must not change the result of a save.
		}
	}

	get #cur(): Save | undefined {
		return this.#saves[0];
	}

	/** Whether there is a complete save of this form (load() checks its frames). */
	get present(): boolean {
		return this.#saves.length > 0;
	}

	/** Whether there is a save of another form, which only another release can read. Only dropOthers() and clear() remove it. */
	get foreign(): boolean {
		return this.#foreign.size > 0;
	}

	#metaHash(h: Pick<Head, "parts">, m: Uint8Array): string {
		return this.codec.hash(m, this.codec.hash(enc.encode(h.parts.at(-1)!.id))).toString(16);
	}

	#metaOf(f: SyncFile, h: Head): string | null {
		const b = new Uint8Array(h.metaBytes);
		return readFull(f, b, h.meta) && this.#metaHash(h, b) === h.metaHash ? dec.decode(b) : null;
	}

	/** The meta block, or null if there is no save. */
	meta<T>(): T | null {
		const c = this.#cur, m = c && this.#metaOf(c.f, c.head);
		return m ? JSON.parse(m) as T : null;
	}

	/** Save the pages outside the free bitmap (low bit first). Keep memory still until this resolves. */
	save(mem: Uint8Array, free: Uint8Array | undefined, meta: unknown, o: SaveOptions = {}): Promise<SaveStats> {
		return this.#serial(() => this.#save(mem, free, meta, o));
	}

	/** Where a save with all pages goes: never over the save that counts, and never over one of another release. */
	async #otherFile(): Promise<SyncFile> {
		for (;;) {
			const cur = this.#cur, f = this.#files.find((x) => x !== cur?.f && !this.#foreign.has(x));
			if (!f) throw new CodedError("snapshot-other-abi", "both files have a saved machine that this program cannot read");
			// An older save goes only when the newer one is good. If it is not, the older one counts, and another file is free.
			if (cur && this.#saves.some((s) => s.f === f) && !await this.#checkBase(cur)) continue;
			// The same for its name: after a power cut the older save can be the only one that is still there.
			if (!this.#named && this.#saves.some((s) => s.f === f) && !await this.#safeNames()) throw new CodedError("disk-failed", "the name of the newest save is not safe, so the older one stays");
			this.#settle();
			return f;
		}
	}

	/** Check the base before a new save can depend on it or spend its fallback. */
	async #checkBase(cur: Save, signal?: AbortSignal): Promise<boolean> {
		try {
			await this.#replay(signal, () => {});
			return true;
		} catch (e) {
			if (codeOf(e) !== "snapshot-damaged") throw e;
			await this.#reject(cur);
			return false;
		}
	}

	/** The save that counts must survive a power cut before anything goes over an older one. */
	#settle(): void {
		const f = this.#cur?.f;
		if (!f || this.#flushed.has(f)) return;
		f.flush();
		this.#flushed.add(f);
	}

	async #save(mem: Uint8Array, free: Uint8Array | undefined, meta: unknown, { signal, quick = false }: SaveOptions): Promise<SaveStats> {
		const t0 = performance.now(), { codec } = this, { raw } = codec, total = mem.byteLength / PAGE;
		let cur = this.#cur;
		if (mem.byteLength % PAGE) throw new Error("snapshot: the memory is not whole pages");
		const [first, ...later] = cur?.head.parts ?? [], changes = later.reduce((n, p) => n + p.end - p.at, 0);
		let base = cur && this.#known?.length === total && !this.#unsure && later.length < MOST_PARTS && (quick || changes < (first!.end - first!.at) / 2) ? this.#known : null;
		if (base && (this.#proved !== cur!.head || this.#saves.length > 1) && !await this.#checkBase(cur!, signal)) base = null;
		if (!quick && base) this.#trim();
		const f = base ? cur!.f : await this.#otherFile();
		cur = this.#cur;
		const start = base ? cur!.head.meta + cur!.head.metaBytes : DATA;
		const part: Part = { id: randomId(), at: start, frames: 0, end: start }, seq = ++this.#seq;
		const st: SaveStats = { pages: 0, freePages: 0, zeroPages: 0, samePages: 0, live: 0, bytes: 0, size: 0, ms: 0, flushMs: 0, verifyMs: 0, named: false };
		const now = new BigUint64Array(total), out = new FrameWriter(f, codec, part), gone = new FrameWriter(f, codec, part, true), zero: number[] = [];
		let turn = t0;
		for (let p = 0; p < total; p++) {
			if (p % LOOK === 0 && performance.now() - turn > TURN) {
				// Nothing of the guest waits in a buffer while others run.
				out.flush();
				await breathe();
				signal?.throwIfAborted();
				turn = performance.now();
			}
			if (free && free[p >> 3]! & (1 << (p & 7))) st.freePages++;
			else {
				raw.set(mem.subarray(p * PAGE, (p + 1) * PAGE), out.fill * PAGE);
				if (!codec.zeroPage(out.fill)) {
					st.live++;
					const h = now[p] = codec.hashPage(out.fill);
					if (base?.[p] === h) st.samePages++;
					else out.add(p);
					continue;
				}
				st.zeroPages++;
			}
			if (base?.[p]) zero.push(p);
		}
		out.flush();
		for (const p of zero) gone.add(p);
		gone.flush();
		st.pages = out.pages;
		const m = enc.encode(JSON.stringify(meta)), at = part.end, parts = base ? [...cur!.head.parts, part] : [part];
		writeFull(f, m, at);
		const t1 = performance.now();
		f.flush();
		st.flushMs = performance.now() - t1;
		signal?.throwIfAborted();
		const head: Head = { seq, parts, meta: at, metaBytes: m.length, metaHash: this.#metaHash({ parts }, m), total, live: st.live, sum: this.#sum(now), named: this.#named };
		if (!quick) {
			const t2 = performance.now();
			await this.#check(f, part, now, signal);
			if (this.#metaOf(f, head) === null) throw new Error("snapshot: the meta block is damaged");
			st.verifyMs = performance.now() - t2;
			signal?.throwIfAborted();
		}
		// From here on the new save can be the one that counts, also if this throws.
		const slot = cur?.f === f ? 1 - cur.slot : 0;
		this.#unsure = true;
		const t3 = performance.now();
		this.#flushed.delete(f);
		writeSlot(f, codec, slot, head);
		st.flushMs += performance.now() - t3;
		this.#unsure = false;
		this.#own = true;
		this.#flushed.add(f);
		// The older saves of this file are gone, if this was a save of all pages.
		this.#saves = [{ f, slot, head }, ...this.#saves.filter((s) => s.f !== f || base && s.slot !== slot)];
		this.#known = now;
		this.#proved = quick ? null : head;
		if (!head.named) void this.#safeNames().then((ok) => (ok ? this.#serial(() => this.#sign()) : undefined)).catch(() => {});
		st.named = head.named;
		st.bytes = at + m.length - start;
		st.size = at + m.length;
		st.ms = performance.now() - t0;
		return st;
	}

	/** Wait until the names are safe, with one more try. */
	#safeNames(): Promise<boolean> {
		return this.#wait ??= this.#names.then((ok) => ok || (this.#names = this.#name())).finally(() => (this.#wait = null));
	}

	/** The names of the files are safe now: give the current save a head that says so. The old head stays good until this one is. */
	async #sign(): Promise<void> {
		const cur = this.#cur;
		if (!cur || cur.head.named || !this.#named) return;
		// The new head takes the place of an older save, so the current one must be good. If it is not, a load finds that out.
		if (this.#saves.some((s) => s !== cur && s.f === cur.f)) await this.#replay(undefined, () => {});
		this.#settle();
		const head: Head = { ...cur.head, seq: ++this.#seq, named: true }, slot = 1 - cur.slot;
		this.#flushed.delete(cur.f);
		writeSlot(cur.f, this.codec, slot, head);
		this.#flushed.add(cur.f);
		this.#saves = [{ f: cur.f, slot, head }, ...this.#saves.filter((s) => s.f !== cur.f)];
		if (this.#proved === cur.head) this.#proved = head;
	}

	#sum(known: BigUint64Array): string {
		return this.codec.hash(new Uint8Array(known.buffer, known.byteOffset, known.byteLength)).toString(16);
	}

	/** Compare the pages in the file with the hashes of the guest's pages. */
	async #check(f: SyncFile, part: Part, now: BigUint64Array, signal?: AbortSignal): Promise<void> {
		let turn = performance.now();
		for (const runs of readFrames(f, this.codec, part, now.length)) {
			for (const { page, count, from } of runs) {
				for (let k = 0; k < count; k++) if (now[page + k] !== (from < 0 ? 0n : this.codec.hashPage(from + k))) throw new Error(`snapshot: a page (${page + k}) is damaged on its way to the file`);
			}
			if (performance.now() - turn < TURN) continue;
			await breathe();
			signal?.throwIfAborted();
			turn = performance.now();
		}
	}

	/** Read all of the current save. `take` gets each run while its pages are in raw. Throws if anything is not as it was saved. */
	async #replay(signal: AbortSignal | undefined, take: (runs: Run[], first: boolean) => void): Promise<BigUint64Array> {
		const cur = this.#cur;
		if (!cur) throw new Error("snapshot: the file has none");
		// All that the next worker will read, also the head and the meta block.
		const disk = readSlot(cur.f, this.codec, cur.slot);
		if (!disk || disk === "foreign" || disk.seq !== cur.head.seq || disk.sum !== cur.head.sum || this.#metaOf(cur.f, disk) === null) throw new Error("snapshot: the meta block or the head is damaged");
		const { f, head: h } = cur, known = new BigUint64Array(h.total);
		let turn = performance.now();
		for (const part of h.parts) {
			for (const runs of readFrames(f, this.codec, part, h.total)) {
				for (const { page, count, from } of runs) {
					if (from < 0) known.fill(0n, page, page + count);
					else for (let k = 0; k < count; k++) known[page + k] = this.codec.hashPage(from + k);
				}
				take(runs, part === h.parts[0]);
				if (performance.now() - turn < TURN) continue;
				await breathe();
				signal?.throwIfAborted();
				turn = performance.now();
			}
		}
		if (this.#sum(known) !== h.sum) throw new Error("snapshot: a page is not the one that was saved, the file is damaged");
		this.#proved = h;
		return known;
	}

	/**
	 * Write the saved pages into `dst`, which is zero from `usedEnd` on, and
	 * clear the pages below it that the save does not have. Throws if the save
	 * is damaged: `dst` is then not usable, and reject() goes to the save
	 * before it.
	 */
	load(dst: Uint8Array, usedEnd: number): Promise<LoadStats> {
		return this.#serial(async () => {
			const t0 = performance.now(), h = this.#cur?.head;
			if (h && h.total * PAGE !== dst.byteLength) throw new Error("snapshot: the file has a memory of another size");
			dst.fill(0, 0, Math.min(Math.ceil(usedEnd / PAGE) * PAGE, dst.byteLength));
			this.#known = await this.#replay(undefined, (runs, first) => {
				for (const { page, count, from } of runs) {
					if (from >= 0) dst.set(this.codec.raw.subarray(from * PAGE, (from + count) * PAGE), page * PAGE);
					else if (!first) dst.fill(0, page * PAGE, (page + count) * PAGE);
				}
			});
			return { pages: h!.live, bytes: h!.parts.reduce((n, p) => n + p.end - p.at, 0), ms: performance.now() - t0 };
		});
	}

	/** Read all of the current save, as a load does. Throws if it is damaged. */
	verify(signal?: AbortSignal): Promise<void> {
		return this.#serial(async () => void await this.#replay(signal, () => {}));
	}

	/** The same for the save `which`, if it still counts, for a machine that will live only in this file. A save that is damaged is forgotten (reject). */
	prove(which: string | undefined): Promise<void> {
		return this.#serial(async () => {
			const cur = this.#cur;
			if (!cur || this.current !== which) throw new Error("snapshot: the file has another save now");
			await this.#replay(undefined, () => {}).catch(async (e) => {
				// An error of the drive says nothing about the save.
				if (codeOf(e) === "snapshot-damaged") await this.#reject(cur);
				throw e;
			});
			if (cur.head.named) {
				this.#settle();
				return;
			}
			if (!await this.#safeNames()) throw new CodedError("disk-failed", "the names of the files are not safe, so the memory stays");
			await this.#sign();
		});
	}

	/** Names the save that counts now, for reject(). */
	get current(): string | undefined {
		return this.#cur?.head.parts.at(-1)!.id;
	}

	/** The save `which` is damaged: forget it, durably. The one before it counts now, if there is one. */
	reject(which = this.current): Promise<void> {
		return this.#serial(() => this.#reject(this.#saves.find((s) => s.head.parts.at(-1)!.id === which)));
	}

	async #reject(bad: Save | undefined): Promise<void> {
		if (!bad) return;
		const id = bad.head.parts.at(-1)!.id;
		try {
			wipeSlot(bad.f, bad.slot);
		} finally {
			// What the files say now is what the next worker sees.
			this.#scan();
		}
		// A save can have two heads (#sign). The other one is as good as the pages are.
		if (this.current !== id) return;
		const twin = this.#cur!, again = await this.#replay(undefined, () => {}).then(() => null, (e) => e as Error);
		if (!again || codeOf(again) !== "snapshot-damaged") return;
		try {
			wipeSlot(twin.f, twin.slot);
		} finally {
			this.#scan();
		}
	}

	/** Forget all saves, also those of another release. It is durable when this resolves. */
	clear(): Promise<void> {
		return this.#serial(() => this.#clear());
	}

	/** This release runs: forget the saves that it found and could not use, but not one that it made. */
	dropOthers(): Promise<void> {
		return this.#serial(() => {
			if (!this.#own) return this.#clear();
			for (const f of this.#foreign) {
				if (f === this.#cur?.f) continue;
				this.#settle();
				this.#empty(f);
				this.#foreign.delete(f);
			}
		});
	}

	#clear(): void {
		try {
			for (const f of this.#files) this.#empty(f);
		} finally {
			this.#scan();
		}
	}

	/** Give the space of the older save back. */
	trim(): Promise<void> {
		return this.#serial(async () => {
			const cur = this.#cur;
			if (cur && this.#proved === cur.head && this.#saves.some((s) => s.f !== cur.f) && !await this.#checkBase(cur)) return;
			this.#trim();
		});
	}

	/** Only when this object has read all of the current save, or made it: then nobody needs the one before it. */
	#trim(): void {
		const cur = this.#cur;
		if (!cur || this.#proved !== cur.head || this.#unsure || !cur.head.named) return;
		for (const f of this.#files) {
			if (f === cur.f || this.#foreign.has(f)) continue;
			try {
				if (!f.getSize()) continue;
				this.#settle();
				this.#empty(f);
				this.#saves = this.#saves.filter((s) => s.f !== f);
			} catch {
				// It is only space. The next save tries this again.
			}
		}
	}

	#empty(f: SyncFile): void {
		for (const slot of [0, 1]) wipeSlot(f, slot);
		f.truncate(0);
	}

	/** An operation that runs ends first, and no other one starts. */
	close(): void {
		const end = () => { for (const f of this.#files) f.close(); };
		if (this.#closed) return;
		this.#closed = true;
		if (this.#busy) void this.#queue.then(end);
		else end();
	}
}
