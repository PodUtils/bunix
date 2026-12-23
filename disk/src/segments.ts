// SPDX-License-Identifier: 0BSD
// The pool of segment files: which ones are in use, how much of each is
// live, and which handles are open.
//
// The host opens a file only asynchronously, but reads and writes it
// synchronously. The pool thus keeps some empty segments open in advance
// (`ready`), and it closes the handles that nobody used for a long time.

import { errorName, type Backend, type SyncFile } from "./backend.ts";
import { MAX_SLOTS, UNIT, UNIT_BITS, segName } from "./format.ts";

const FREE = 0, USED = 1;
/** Empty segments to keep open: one for the log and one for the collector. */
const READY = 2;
/** With fewer free files than this, make new ones: durable names take up to a second. */
const EARLY = 4;

export interface PoolOptions {
	/** Files to add when the pool has no free segment. */
	batch: number;
	/** Handles to keep open. */
	maxOpen: number;
}

export class Segments {
	readonly be: Backend;
	readonly opts: PoolOptions;
	/** Files in the pool. */
	count = 0;
	/** Per segment: FREE or USED, bytes written, blocks written, live blocks. */
	readonly state = new Uint8Array(MAX_SLOTS);
	readonly used = new Uint32Array(MAX_SLOTS);
	readonly total = new Uint32Array(MAX_SLOTS);
	readonly live = new Uint32Array(MAX_SLOTS);
	/** The first checkpoint that has the segment since it was empty, or 0. With `line` of the store it names the content: the bytes at a place never change then. */
	readonly born = new Uint32Array(MAX_SLOTS);
	/** The id of the next checkpoint. */
	nextCkpt = 1;
	/** The first checkpoint that has no reference to the segment, or 0. */
	readonly deadAt = new Uint32Array(MAX_SLOTS);
	/** Segments with writes that a guest flush must make durable. */
	readonly dirty = new Set<number>();
	/** Segments that a different thread flushes now, and how many times. */
	readonly flushing = new Map<number, number>();
	/** Segments with copies that only the next checkpoint must make durable. */
	readonly coldDirty = new Set<number>();
	/** Users that need segment s open: a head, the collector, or a request that waits for more than one segment. */
	readonly pins = new Uint16Array(MAX_SLOTS);
	/** A segment was emptied: its locations can get new content. */
	onReclaim: () => void = () => {};
	/** All names of now are durable. */
	onNames: () => void = () => {};
	#open = new Map<number, SyncFile>();
	#opening = new Map<number, Promise<SyncFile>>();
	#ready: number[] = [];
	#preparing: Promise<void> | null = null;
	#extending: Promise<void> | null = null;
	/** Segments that can have old content although they are free. */
	#suspect = new Set<number>();
	/** Free segments that have no file, or whose name is perhaps not durable. Nobody uses them before extend(). */
	readonly absent = new Set<number>();
	/** extend() made names durable that the newest checkpoint calls uncertain. */
	confirmed = false;
	closed = false;

	constructor(be: Backend, opts: PoolOptions) {
		this.be = be;
		this.opts = opts;
	}

	/** For BlockMap: the record at loc gained or lost live blocks. */
	readonly onLive = (loc: number, delta: number): void => {
		const s = loc >>> UNIT_BITS;
		this.live[s] = this.live[s]! + delta;
	};

	get openCount(): number {
		return this.#open.size;
	}

	/** The open handle of segment s, if it is open. */
	get(s: number): SyncFile | undefined {
		const f = this.#open.get(s);
		if (f && this.#open.size > this.opts.maxOpen / 2) {
			this.#open.delete(s);
			this.#open.set(s, f);
		}
		return f;
	}

	/** Open segment s and keep it open until release(). */
	hold(s: number): Promise<SyncFile> {
		this.pins[s] = this.pins[s]! + 1;
		return this.open(s);
	}

	release(s: number): void {
		this.pins[s] = this.pins[s]! - 1;
	}

	/** Open segment s. A different open can close it again before the caller runs: use get() after the wait, or hold(). */
	open(s: number): Promise<SyncFile> {
		const have = this.#open.get(s);
		if (have) return Promise.resolve(have);
		let p = this.#opening.get(s);
		if (!p) {
			p = this.be.open(segName(s), false).then((f) => {
				if (this.closed) {
					f.close();
					throw new Error("the disk is closed");
				}
				this.#open.set(s, f);
				this.#evict(s);
				return f;
			}).finally(() => this.#opening.delete(s));
			this.#opening.set(s, p);
		}
		return p;
	}

	#evict(keep: number): void {
		for (const [s, f] of this.#open) {
			if (this.#open.size <= this.opts.maxOpen) break;
			if (s === keep || this.pins[s] || this.dirty.has(s) || this.flushing.has(s) || this.coldDirty.has(s) || this.#ready.includes(s)) continue;
			this.#open.delete(s);
			f.close();
		}
	}

	/** Take an empty open segment and hold it, or undefined: then wait for prepare(). */
	take(): number | undefined {
		const s = this.#ready.shift();
		if (s !== undefined) {
			this.state[s] = USED;
			this.pins[s] = this.pins[s]! + 1;
			this.used[s] = this.total[s] = this.deadAt[s] = 0;
			this.born[s] = this.nextCkpt;
		}
		if (this.#ready.length < READY) this.prepare().catch(() => {});
		return s;
	}

	/** Mark segment s as in use without take(): recovery found it in the log. */
	adopt(s: number): void {
		this.state[s] = USED;
		this.born[s] = this.nextCkpt;
		this.deadAt[s] = 0;
		this.#suspect.delete(s);
		this.absent.delete(s);
	}

	/** Open empty segments until READY of them are open. It makes new files if the pool has none. */
	prepare(): Promise<void> {
		return this.#preparing ??= this.#prepare().finally(() => { this.#preparing = null; });
	}

	async #prepare(): Promise<void> {
		while (this.#ready.length < READY && !this.closed) {
			let s = 0;
			while (s < this.count && (this.state[s] !== FREE || this.#ready.includes(s) || this.absent.has(s))) s++;
			if (s === this.count) {
				await this.#more();
				continue;
			}
			// First, so that sweep() does not touch this segment while it opens.
			this.#suspect.delete(s);
			const f = await this.hold(s);
			if (f.getSize()) f.truncate(0);
			this.#ready.push(s);
			this.release(s);
		}
		let free = 0;
		for (let s = 0; s < this.count; s++) if (this.state[s] === FREE && !this.absent.has(s)) free++;
		if (free < Math.min(EARLY, this.opts.batch) && this.count < MAX_SLOTS && !this.closed) this.#more().catch(() => {});
	}

	/** Add files, once for all callers. */
	#more(): Promise<void> {
		return this.#extending ??= this.extend(this.opts.batch).finally(() => { this.#extending = null; });
	}

	/** Add n files to the pool. A file gets data only after its name is durable. */
	async extend(n: number): Promise<void> {
		const from = this.count, late = [...this.absent], to = late.length ? from : Math.min(MAX_SLOTS, from + n);
		if (to === from && !late.length) throw new Error("the disk has the largest number of segments");
		const have = new Set(late.length ? await this.be.list() : []);
		await this.create(late.length ? late.filter((s) => !have.has(segName(s))) : Array.from({ length: to - from }, (_, i) => from + i));
		await this.be.syncNames();
		this.onNames();
		this.confirmed ||= late.length > 0;
		this.absent.clear();
		this.count = to;
	}

	/** Make the files of the given segments. */
	async create(list: number[]): Promise<void> {
		let next = 0;
		const all = await Promise.allSettled(Array.from({ length: 8 }, async () => {
			while (next < list.length && !this.closed) (await this.be.open(segName(list[next++]!), true)).close();
		})), bad = all.find((x) => x.status === "rejected");
		if (bad) throw bad.reason;
		if (this.closed) throw new Error("the disk is closed");
	}

	/** Empty segment s and give its space back. The host gives the quota back only when the handle closes. */
	async reclaim(s: number): Promise<void> {
		// Not free until the end, so that prepare() does not take it.
		this.state[s] = USED;
		const f = await this.hold(s);
		await f.settle?.();
		if (f.getSize()) f.truncate(0);
		this.#open.delete(s);
		f.close();
		this.dirty.delete(s);
		this.coldDirty.delete(s);
		this.release(s);
		this.#suspect.delete(s);
		this.onReclaim();
		this.used[s] = this.total[s] = this.deadAt[s] = this.born[s] = 0;
		this.state[s] = FREE;
	}

	/** After recovery: free segments can have the content of writes that the crash made void. */
	suspectFree(): void {
		for (let s = 0; s < this.count; s++) if (this.state[s] === FREE) this.#suspect.add(s);
	}

	/** Empty the free segments that still have content. The result is false when there is more to do. */
	async sweep(max: number): Promise<boolean> {
		for (const s of this.#suspect) {
			if (max-- <= 0) return false;
			if (this.state[s] !== FREE || this.#ready.includes(s) || this.#opening.has(s)) {
				this.#suspect.delete(s);
				continue;
			}
			const size = await this.be.size(segName(s)).catch(() => 0);
			if (size && this.#suspect.has(s) && this.state[s] === FREE && !this.#opening.has(s)) await this.reclaim(s);
			this.#suspect.delete(s);
		}
		return true;
	}

	/** Bytes in all segments. */
	get bytes(): number {
		let n = 0;
		for (let s = 0; s < this.count; s++) n += this.used[s]!;
		return n;
	}

	/** Bytes of segment s that hold no live data (an estimate from block counts). */
	garbage(s: number): number {
		const t = this.total[s]!;
		return t ? Math.round(this.used[s]! * (1 - this.live[s]! / t)) : this.used[s]!;
	}

	/** Bytes that a reference with `len` units has. */
	static bytesOf(len: number): number {
		return len * UNIT;
	}

	/** For a stop: nobody makes or opens files from now on, and those on their way are closed when this resolves. */
	async settled(): Promise<void> {
		this.closed = true;
		for (let all; (all = [this.#preparing, this.#extending, ...this.#opening.values()].filter((p) => p)).length;) await Promise.allSettled(all);
	}

	close(): void {
		this.closed = true;
		for (const f of this.#open.values()) {
			try { f.close(); } catch {}
		}
		this.#open.clear();
	}
}

/** The file list of a pool: how many segments, and which of them are missing. A file with a different name is not ours. */
export function poolNames(names: string[]): { count: number; missing: number[] } {
	const have = new Set<number>();
	for (const n of names) {
		const s = Number(/^seg-(\d+)$/.exec(n)?.[1] ?? -1);
		if (s >= 0 && s < MAX_SLOTS && n === segName(s)) have.add(s);
	}
	const count = have.size ? Math.max(...have) + 1 : 0, missing: number[] = [];
	for (let s = 0; s < count; s++) if (!have.has(s)) missing.push(s);
	return { count, missing };
}
