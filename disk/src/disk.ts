// SPDX-License-Identifier: 0BSD
// SegDisk: a thin, compressed, log-structured disk in a pool of files.
// README.md has the format and the crash argument.
//
// All methods for the guest finish at once when they can. They give a promise
// only when a file must be opened first or when the host has no space.

import { CorruptDiskError, DiskInUseError, errorName, isFull, readFully, type Backend, type SyncFile } from "./backend.ts";
import { loadCkpt } from "./ckpt.ts";
import type { Codec } from "./codec.ts";
import { BLOCK, CKPT, CLUSTER, CLUSTER_BLOCKS, MAX_SEGMENT, RESERVE, SUPER, SUPER_SLOT, UNIT, decodeSuper, segName, type Super } from "./format.ts";
import { Job, letGo, readStep, writeStep } from "./io.ts";
import { Keeper, type CkptState, type Files, type KeeperOptions, type Space } from "./keeper.ts";
import { Store, writeSuper } from "./log.ts";
import { findCkpts, replay, type Recovery } from "./recover.ts";
import { Segments, poolNames } from "./segments.ts";

export type MaybePromise<T> = T | Promise<T>;

export interface DiskOptions extends KeeperOptions {
	name?: string;
	/** Time to wait for a different owner of the files to close them. */
	waitMs?: number;
	/** Handles to keep open, and files to add when the pool is empty. */
	maxOpen?: number;
	batch?: number;
	/** Open damaged files too, as a disk that is not complete. Only for a caller that then calls format(). */
	damaged?: boolean;
}

export interface FormatOptions {
	/** Bytes that the guest sees. */
	size: number;
	/** A free text: what the disk is. */
	identity?: string;
	/** Bytes in a segment (default 32 MiB, which is the maximum). */
	segment?: number;
	uid?: string;
	gen?: number;
	/** Writes the first content. A cut before its end gives no disk, not a part of one. */
	fill?: () => Promise<void>;
}

/** A step of a request that writes: null when it is complete, or a promise to wait for before the next try. */
type Step = (s: Store) => Promise<unknown> | null;

export class SegDisk {
	readonly name: string;
	readonly be: Backend;
	readonly codec: Codec;
	/** What recovery did at open. */
	recovery: Recovery | null = null;
	/** The first I/O error of a write or a flush: all writes after it fail. */
	failed: Error | null = null;
	#o: DiskOptions;
	#superFile: SyncFile;
	#files: Files | null = null;
	#keeper: Keeper | null = null;
	/** The next write starts a new write generation. */
	#sealed = true;
	#closed = false;

	private constructor(be: Backend, o: DiskOptions, c: Codec, superFile: SyncFile) {
		this.be = be;
		this.#o = o;
		this.name = o.name ?? "disk";
		this.codec = c;
		this.#superFile = superFile;
	}

	/**
	 * Open the disk. If `complete` is false after this, the files have no
	 * disk: call format(). A damaged disk is an error, so that nobody formats
	 * it without a decision.
	 */
	static async open(be: Backend, o: DiskOptions = {}): Promise<SegDisk> {
		const until = Date.now() + (o.waitMs ?? 5000);
		let f: SyncFile;
		for (;;) {
			try {
				f = await be.open(SUPER, true);
				break;
			} catch (e) {
				if (errorName(e) !== "DiskInUseError") throw e;
				if (Date.now() >= until) throw new DiskInUseError(`${o.name ?? "the disk"} is open in a different tab or worker`);
				await new Promise((r) => setTimeout(r, 50));
			}
		}
		const c = Store.codec(), d = new SegDisk(be, o, c, f);
		try {
			const bytes = new Uint8Array(2 * SUPER_SLOT);
			const sup = decodeSuper(c, c.buffers[2]!, bytes.subarray(0, readFully(f, bytes, 0)));
			// A format writes a checkpoint only after the superblock and all names are durable.
			if (!sup && !o.damaged && (await be.list()).includes(CKPT[0]) && await be.size(CKPT[0])) throw new CorruptDiskError(`${d.name}: the superblock is damaged`);
			if (sup?.complete && !o.damaged) await d.#load(sup);
			return d;
		} catch (e) {
			d.#release();
			throw e;
		}
	}

	get complete(): boolean {
		return this.#keeper !== null;
	}

	get keeper(): Keeper {
		if (!this.#keeper) throw new Error(`${this.name}: ${this.#closed ? "closed" : "no format"}`);
		return this.#keeper;
	}

	get store(): Store {
		return this.keeper.store;
	}

	get size(): number {
		return this.#keeper?.store.super.size ?? 0;
	}

	get super(): Super {
		return this.store.super;
	}

	get space(): Space {
		return this.#keeper?.space ?? "ok";
	}

	// --- open and format ---------------------------------------------------------

	#newStore(sup: Super): Store {
		const segs = new Segments(this.be, { batch: this.#o.batch ?? 64, maxOpen: this.#o.maxOpen ?? 64 });
		return new Store(segs, this.codec, sup, this.#superFile);
	}

	async #openFiles(): Promise<Files> {
		if (this.#files) return this.#files;
		const ckpts: SyncFile[] = [];
		for (const n of CKPT) ckpts.push(await this.be.open(n, true));
		return this.#files = { ckpts, reserve: await this.be.open(RESERVE, true) };
	}

	#keep(s: Store, ckpt: CkptState): Keeper {
		return this.#keeper = new Keeper(this.be, s, this.#files!, ckpt, this.#o);
	}

	async #load(sup: Super): Promise<void> {
		const files = await this.#openFiles(), { count, missing } = poolNames(await this.be.list());
		let fallback = false;
		for (const h of findCkpts(this.#newStore(sup), files.ckpts)) {
			const s = this.#newStore(sup), { segs } = s;
			segs.count = count;
			if (!loadCkpt(s, files.ckpts[h.slot]!, h)) {
				segs.close();
				fallback = true;
				continue;
			}
			for (let i = count; i < h.slots; i++) missing.push(i);
			const lost = missing.filter((i) => segs.state[i]);
			if (lost.length) throw new CorruptDiskError(`${this.name}: segment files are missing: ${lost.join(", ")}`);
			await segs.create(missing);
			// A session that ended early can leave files with names that are not durable yet.
			if (missing.length || count > h.slots) await this.be.syncNames();
			this.recovery = { id: h.id, slot: h.slot, fallback, ...await replay(s, h) };
			// The checkpoint can still be in the cache of the host only.
			this.#keep(s, { id: h.id, slot: h.slot, size: h.bytes, safe: false });
			return;
		}
		throw new CorruptDiskError(`${this.name}: both checkpoints are damaged`);
	}

	/** Make a new empty disk. All data in the files is lost. */
	async format(f: FormatOptions): Promise<void> {
		const segment = f.segment ?? MAX_SEGMENT;
		if (segment % UNIT || segment < 2 * CLUSTER || segment > MAX_SEGMENT) throw new Error(`bad segment size ${segment}`);
		if (!(f.size > 0) || f.size % BLOCK || f.size / BLOCK > 0xffffffff) throw new Error(`bad disk size ${f.size}`);
		if (this.#closed) throw new Error(`${this.name}: closed`);
		await this.#keeper?.settle();
		this.#keeper?.close();
		this.#keeper = null;
		this.failed = null;
		this.recovery = null;
		const uid = f.uid ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
		const sup: Super = {
			version: 1, seq: 1, uid, size: f.size, segment, complete: false, gen: f.gen ?? 0, identity: f.identity ?? "", created: Date.now(),
		};
		// Not complete, and in both slots: a cut from here on gives no disk, not a part of one.
		const scratch = this.codec.buffers[2]!;
		writeSuper(this.codec, scratch, this.#superFile, sup);
		writeSuper(this.codec, scratch, this.#superFile, { ...sup, seq: 2 });
		await this.#openFiles();
		const s = this.#newStore({ ...sup, seq: 2 }), { segs } = s, { count, missing } = poolNames(await this.be.list());
		await segs.create(missing);
		segs.count = count;
		for (let i = 0; i < count; i++) if (await this.be.size(segName(i))) await segs.reclaim(i);
		if (count) await this.be.syncNames();
		await segs.prepare();
		s.setHead(s.log, segs.take()!, 0);
		const k = this.#keep(s, { id: 0, slot: 1, size: 0, safe: true });
		k.checkpointNow();
		if (f.fill) {
			this.#sealed = false;
			try {
				await f.fill();
				await k.checkpoint();
			} catch (e) {
				this.#keeper = null;
				k.close();
				throw e;
			}
		}
		k.checkpointNow();
		k.secure();
		await k.takeReserve();
		s.writeSuper({ complete: true });
		this.#sealed = true;
	}

	/** Make the disk larger. The new space is empty. */
	grow(size: number, identity?: string): void {
		const s = this.store;
		if (size < s.super.size || size % BLOCK || size / BLOCK > 0xffffffff) throw new Error(`cannot change the size from ${s.super.size} to ${size}`);
		s.writeSuper({ size, ...(identity === undefined ? {} : { identity }) });
		s.map.grow(Math.ceil(size / CLUSTER));
	}

	// --- guest requests ------------------------------------------------------------

	read(off: number, views: Uint8Array[]): MaybePromise<void> {
		const { store, reader } = this.keeper, j = new Job(off, views), wait = readStep(store, reader, j);
		if (wait) return this.#waitRead(j, wait);
	}

	async #waitRead(j: Job, wait: Promise<unknown> | null): Promise<void> {
		const { store, reader } = this.keeper;
		try {
			while (wait) {
				await wait;
				if (this.#closed) throw new Error(`${this.name}: closed`);
				wait = readStep(store, reader, j);
			}
		} finally {
			letGo(store, j);
		}
	}

	write(off: number, views: Uint8Array[]): MaybePromise<void> {
		const j = new Job(off, views);
		if (off % BLOCK || j.len % BLOCK) return this.#unaligned(j);
		return this.#change((s) => {
			if (this.#keeper!.due) {
				const early = this.#keeper!.early();
				if (early) return early;
				const room = s.reserveLog(0);
				if (room !== true) return room;
				this.#keeper!.checkpointNow();
			}
			return writeStep(s, j);
		});
	}

	/** A write that is not in whole blocks: read the blocks, change them, and write them. */
	async #unaligned(j: Job): Promise<void> {
		const lo = Math.floor(j.off / BLOCK) * BLOCK, hi = Math.ceil((j.off + j.len) / BLOCK) * BLOCK;
		const data = new Uint8Array(hi - lo);
		await this.read(lo, [data]);
		j.gather(data, j.off - lo, 0, j.len);
		await this.write(lo, [data]);
	}

	/** The blocks that are completely in the range become empty. */
	discard(off: number, len: number): MaybePromise<void> {
		const first = Math.ceil(off / BLOCK), end = Math.floor((off + len) / BLOCK);
		if (end <= first) return;
		const c = this.store.map.next(Math.floor(first / CLUSTER_BLOCKS));
		if (c < 0 || c * CLUSTER_BLOCKS >= end) return;
		return this.#change((s) => {
			const room = s.reserveLog(UNIT);
			if (room !== true) return room;
			s.trim(first, end - first);
			return null;
		});
	}

	writeZeroes(off: number, len: number): MaybePromise<void> {
		if (off % BLOCK || len % BLOCK) return this.#zeroEdges(off, len);
		return this.discard(off, len);
	}

	async #zeroEdges(off: number, len: number): Promise<void> {
		const end = off + len, lo = Math.min(end, Math.ceil(off / BLOCK) * BLOCK), hi = Math.max(lo, Math.floor(end / BLOCK) * BLOCK);
		if (lo > off) await this.write(off, [new Uint8Array(lo - off)]);
		await this.discard(lo, hi - lo);
		if (end > hi) await this.write(hi, [new Uint8Array(end - hi)]);
	}

	/** Everything written before this call survives a power cut after it completes. */
	flush(): MaybePromise<void> {
		let later: Promise<unknown> | null = null;
		const wait = this.#change((s) => {
			later = s.flushLogLater();
			return null;
		}, false);
		if (wait) return wait.then(() => this.#flushed(later));
		if (later) return this.#flushed(later);
	}

	async #flushed(later: Promise<unknown> | null): Promise<void> {
		try {
			await later;
		} catch (e) {
			throw this.#fail(e);
		}
		// Another flush or write failed during the wait.
		if (this.failed) throw this.failed;
	}

	/** Run a step that writes. While the host is full it waits: the guest never gets an error for that. */
	#change(step: Step, touch = true): MaybePromise<void> {
		const wait = this.#try(step, touch);
		if (wait) return this.#waitChange(step, touch, wait);
	}

	#try(step: Step, touch: boolean): Promise<unknown> | null {
		if (this.failed) throw this.failed;
		const { store } = this.keeper;
		try {
			if (touch && this.#sealed) {
				store.writeSuper({ gen: store.super.gen + 1 });
				this.#sealed = false;
			}
			return step(store);
		} catch (e) {
			if (isFull(e)) return this.keeper.makeSpace();
			throw this.#fail(e);
		}
	}

	async #waitChange(step: Step, touch: boolean, wait: Promise<unknown> | null): Promise<void> {
		while (wait) {
			try {
				await wait;
			} catch (e) {
				if (!isFull(e)) throw this.#fail(e);
				await this.keeper.makeSpace();
			}
			wait = this.#try(step, touch);
		}
		this.#keeper?.moved();
	}

	#fail(e: unknown): Error {
		if (!this.failed) {
			this.failed = e as Error;
			this.#o.onEvent?.({ type: "error", error: this.failed });
		}
		return this.failed;
	}

	/** For a machine snapshot: make all writes durable now. The next write changes `gen` first. */
	seal(): void {
		this.store.flushLog();
		this.#sealed = true;
	}

	// --- housekeeping and the end ----------------------------------------------------

	/** See Keeper.maintain(). */
	async maintain(idle: boolean, pause?: () => Promise<void>): Promise<boolean> {
		if (this.failed || !this.#keeper) return false;
		try {
			return await this.#keeper.maintain(idle, pause);
		} catch (e) {
			if (!this.#closed) throw this.#fail(e);
			return false;
		}
	}

	/** The owner made space on the host: writes that wait try again now. */
	retry(): void {
		this.#keeper?.retry();
	}

	/**
	 * Finish the work, write a checkpoint and close the files. While the host
	 * is full this waits for space, like each write: close() ends the wait.
	 */
	async stop(): Promise<void> {
		const k = this.#keeper;
		if (k && !this.failed && !this.#closed) {
			await this.flush();
			await k.settle();
			// An error of the checkpoint loses no data: the log has everything.
			if (!k.closed && k.store.sinceCkpt) await k.checkpoint().then(() => k.secure()).then(() => k.store.shorten()).catch(() => {});
		}
		this.close();
	}

	/** Make all writes durable, as far as possible without a wait, and close the files. */
	close(): void {
		if (this.#closed) return;
		try {
			if (!this.failed) this.#keeper?.store.flushLog();
		} catch (e) {
			this.#fail(e);
		}
		this.#release();
	}

	#release(): void {
		this.#closed = true;
		this.#keeper?.close();
		this.#keeper = null;
		for (const f of [...this.#files?.ckpts ?? [], this.#files?.reserve, this.#superFile]) {
			try { f?.close(); } catch {}
		}
		this.be.end?.();
	}

	/** Numbers for the page, the tests and the benchmarks. */
	info(): DiskInfo {
		const { store: s, reader, collector, ckpt } = this.keeper, { segs, map } = s;
		let inUse = 0;
		for (let i = 0; i < segs.count; i++) inUse += segs.state[i]!;
		return {
			size: s.super.size, liveBytes: map.blocks * BLOCK, storedBytes: segs.bytes + ckpt.size, garbage: collector.garbage(),
			segments: inUse, pool: segs.count, openFiles: segs.openCount, mapBytes: map.bytes, refs: map.refs, checkpoint: ckpt.id, ckptSize: ckpt.size,
			...s.stats, reads: reader.reads, readBytes: reader.bytes, cacheHits: reader.hits,
		};
	}
}

export type DiskInfo = Record<string, number>;
