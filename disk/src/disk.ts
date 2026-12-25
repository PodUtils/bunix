// SPDX-License-Identifier: 0BSD
// SegDisk: a thin, compressed, log-structured disk in a pool of files.
// README.md has the format and the crash argument.
//
// All methods for the guest finish at once when they can. They give a promise
// only when a file must be opened first or when the host has no space.

import { NO_FILE, CorruptDiskError, NoDiskError, WrongMachineError, isFull, lock, readFully, type Backend, type SyncFile } from "./backend.ts";
import { loadCkpt, RETAINED_MAPS } from "./ckpt.ts";
import type { Codec } from "./codec.ts";
import { BLOCK, CKPT, CLUSTER, CLUSTER_BLOCKS, MAX_SEGMENT, RESERVE, SUPER, UNIT, segName } from "./format.ts";
import { Job, letGo, readStep, writeStep } from "./io.ts";
import { Keeper, type CkptState, type DiskInfo, type Files, type Space } from "./keeper.ts";
import { Store } from "./log.ts";
import { newId } from "./machine.ts";
import type { DiskOptions, FormatOptions } from "./options.ts";
import { findCkpts, goOn, replay, type Recovery, nameFiles } from "./recover.ts";
import { Segments, poolNames } from "./segments.ts";
import { SLOT, mustKnow } from "./slots.ts";
import { findSuper, nextGen, settleSuper, writeSuper, type Point, type Super } from "./super.ts";

export type { DiskOptions, FormatOptions } from "./options.ts";
export type MaybePromise<T> = T | Promise<T>;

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
	/** A format or an import writes the first content: a full host is an error, because nothing can wait for it. */
	#filling = false;
	/** Changes that wait for something. A later change of the same blocks starts after them. */
	#busy = new Set<{ first: number; end: number; done: Promise<unknown> }>();

	private constructor(be: Backend, o: DiskOptions, c: Codec, superFile: SyncFile) {
		this.be = be;
		this.#o = o;
		this.name = o.name ?? "disk";
		this.codec = c;
		this.#superFile = superFile;
	}

	/**
	 * Open the disk. A damaged disk, a disk of a newer program and a place
	 * without a disk are different errors, so that nobody makes a new disk
	 * over data. With `create`, `complete` can be false: then call format().
	 */
	static async open(be: Backend, o: DiskOptions = {}): Promise<SegDisk> {
		const name = o.name ?? "the disk", c = Store.codec(), d = new SegDisk(be, o, c, await lock(be, SUPER, name, !!o.create, o.waitMs));
		try {
			const bytes = new Uint8Array(2 * SLOT), n = readFully(d.#superFile, bytes, 0), found = findSuper(c, c.buffers[2]!, bytes.subarray(0, n), o.knows);
			if (found.state === "unsupported") mustKnow(name, found.version, found.refuse);
			if (found.state === "ok" && found.slot.complete) {
				const { machine } = found.slot;
				if (o.machine && machine && machine !== o.machine) throw new WrongMachineError(`${name}: the disk belongs to the machine ${machine}`);
				await d.#load(found.slot);
				d.store.super = settleSuper(c, c.buffers[2]!, d.#superFile, found);
				return d;
			}
			if (found.state === "none") {
				// A format makes both slots durable before any other file gets content.
				for (const f of await be.list()) if (f !== SUPER && await be.size(f)) throw new CorruptDiskError(`${name}: the superblock is damaged`);
			}
			if (!o.create) throw new NoDiskError(name, bytes.some((x) => x) ? "partial" : "absent");
			return d;
		} catch (e) {
			d.#release();
			throw e;
		}
	}

	get complete(): boolean {
		return this.#keeper?.store.super.complete === true;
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

	/**
	 * What the content is now. A copy without a write is still the content of
	 * its parent, so a machine snapshot of the parent starts on it. The first
	 * write makes it a point of its own, and two copies never have the same one.
	 */
	get point(): Point {
		const { id, gen, parent } = this.super;
		return gen || !parent ? { id, gen } : parent;
	}

	get space(): Space {
		return this.#keeper?.space ?? "ok";
	}

	// --- open and format ---------------------------------------------------------

	#newStore(sup: Super): Store {
		const segs = new Segments(this.be, { batch: this.#o.batch ?? 64, maxOpen: this.#o.maxOpen ?? 64 });
		return new Store(segs, this.codec, sup, this.#superFile);
	}

	/** Open the other files, and make those that are missing. `have`: the checkpoints that are open. */
	async #openFiles(have: (SyncFile | null)[] = [], ckpts: SyncFile[] = []): Promise<void> {
		if (this.#files) return;
		// A disk that is there opens also if a full host does not take a new file.
		const there = have.length > 0, open = (n: string) => this.be.open(n, true).catch((e) => { if (!there || !isFull(e)) throw e; return NO_FILE; });
		try {
			for (const [i, n] of CKPT.entries()) ckpts.push(have[i] ??= await open(n));
			this.#files = { ckpts, reserve: await open(RESERVE) };
		} catch (e) {
			for (const f of ckpts) f.close();
			throw e;
		}
	}

	#keep(s: Store, ckpt: CkptState): Keeper {
		return this.#keeper = new Keeper(this.be, s, this.#files!, ckpt, this.#o);
	}

	/** Nothing is written before all parts are read: a part of a newer program is an error without a trace. */
	async #load(sup: Super): Promise<void> {
		const names = await this.be.list(), { count, missing } = poolNames(names), ckpts: (SyncFile | null)[] = [];
		let s: Store | null = null;
		try {
			for (const n of CKPT) ckpts.push(names.includes(n) ? await this.be.open(n, false) : null);
			const heads = findCkpts(this.#newStore(sup), ckpts);
			let fallback = false;
			for (const h of heads) {
				mustKnow(`checkpoint ${h.id} of ${this.name}`, h.version, h.refuse, RETAINED_MAPS);
				s = this.#newStore(sup);
				const { segs } = s;
				segs.count = count;
				if (!loadCkpt(s, ckpts[h.slot]!, h)) {
					segs.close();
					fallback = true;
					continue;
				}
				for (let i = count; i < h.slots; i++) missing.push(i);
				const lost = missing.filter((i) => segs.state[i]);
				if (lost.length) throw new CorruptDiskError(`${this.name}: segment files are missing: ${lost.join(", ")}`);
				if (heads.length === 2 && !fallback && h.line) s.line = h.line;
				const end = await replay(s, h);
				// An empty checkpoint file is one that an earlier start made: its name is perhaps not durable.
				const newFiles = ckpts.some((f) => !f?.getSize());
				await this.#openFiles(ckpts);
				const named = await nameFiles(segs, h, count, missing, newFiles) && !this.#files!.ckpts.includes(NO_FILE);
				await goOn(s, h, end);
				this.recovery = { id: h.id, slot: h.slot, fallback, records: end.records, bytes: end.bytes };
				// The checkpoint can still be in the cache of the host only.
				this.#keep(s, { id: h.id, slot: h.slot, size: h.bytes, safe: false }).newFiles = newFiles && !named;
				return;
			}
			throw new CorruptDiskError(`${this.name}: both checkpoints are damaged`);
		} catch (e) {
			s?.segs.close();
			for (const f of ckpts) f?.close();
			throw e;
		}
	}

	/** Make a new empty disk. All data in the files is lost. */
	async format(f: FormatOptions): Promise<void> {
		const segment = f.segment ?? MAX_SEGMENT;
		if (segment % UNIT || segment < 2 * CLUSTER || segment > MAX_SEGMENT) throw new Error(`bad segment size ${segment}`);
		if (!(f.size > 0) || f.size % BLOCK || f.size / BLOCK > 0xffffffff) throw new Error(`bad disk size ${f.size}`);
		if (this.#closed) throw new Error(`${this.name}: closed`);
		await this.#keeper?.settle();
		// The numbers go on from the newest good slot, also after a format that was stopped: no write goes over it, and first it is durable.
		const bytes = new Uint8Array(2 * SLOT), found = findSuper(this.codec, this.codec.buffers[2]!, bytes.subarray(0, readFully(this.#superFile, bytes, 0)), -1);
		this.#superFile.flush();
		// Until here, an error leaves the disk as it was.
		this.#keeper?.close();
		this.#keeper = null;
		this.failed = this.recovery = null;
		// Not complete: a cut from here on gives no disk, not a part of one.
		const sup = writeSuper(this.codec, this.codec.buffers[2]!, this.#superFile, {
			seq: found.state === "ok" ? found.slot.seq : 0, refuse: f.refuse ?? 0, ignore: 0, id: newId(), machine: f.machine ?? "", uid: newId(), size: f.size, segment, complete: false,
			gen: 0, parent: f.parent ?? null, identity: f.identity ?? "", created: Date.now(),
		});
		await this.#openFiles();
		const s = this.#newStore(sup), { segs } = s, { count, missing } = poolNames(await this.be.list());
		try {
			await segs.create(missing);
			segs.count = count;
			for (let i = 0; i < count; i++) if (await this.be.size(segName(i))) await segs.reclaim(i);
			if (count) await this.be.syncNames();
			await segs.prepare();
		} catch (e) {
			segs.close();
			throw e;
		}
		s.setHead(s.log, segs.take()!, 0);
		const k = this.#keep(s, { id: 0, slot: 1, size: 0, safe: true });
		k.checkpointNow();
		if (f.fill) {
			this.#sealed = false;
			this.#filling = true;
			try {
				await f.fill();
				await k.checkpoint();
			} catch (e) {
				this.#keeper = null;
				k.close();
				throw e;
			} finally {
				this.#filling = false;
			}
		}
		k.checkpointNow();
		k.secure();
		await k.takeReserve();
		s.writeSuper({ complete: true });
		this.#sealed = true;
	}

	/** Make the disk larger. The new space is empty. A machine snapshot from before has a smaller disk, so this is a new generation. */
	grow(size: number, identity?: string): void {
		const s = this.store;
		if (size < s.super.size || size % BLOCK || size / BLOCK > 0xffffffff) throw new Error(`cannot change the size from ${s.super.size} to ${size}`);
		// First, because after an error of the second slot the new size is there.
		s.map.grow(Math.ceil(size / CLUSTER));
		s.writeSuper({ size, gen: nextGen(s.super.gen), ...(identity === undefined ? {} : { identity }) });
	}

	// --- guest requests ------------------------------------------------------------

	/** No start can read a log with a record behind the end of the disk. */
	#inside(off: number, len: number): void {
		if (!(Number.isSafeInteger(off) && Number.isSafeInteger(len) && off >= 0 && len >= 0 && off + len <= this.size)) throw new RangeError(`${this.name}: no bytes ${off} to ${off + len}`);
	}

	read(off: number, views: Uint8Array[]): MaybePromise<void> {
		const { store, reader } = this.keeper, j = new Job(off, views);
		this.#inside(off, j.len);
		const wait = readStep(store, reader, j);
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

	/**
	 * Run a change after all earlier changes of the same blocks. A write of a
	 * part of a block reads the block, changes it and writes it. A different
	 * change of this block between these steps would be lost.
	 */
	#inOrder(off: number, len: number, change: () => MaybePromise<void>): MaybePromise<void> {
		this.#inside(off, len);
		const first = Math.floor(off / BLOCK), end = Math.ceil((off + len) / BLOCK);
		let before: Promise<unknown>[] | null = null;
		for (const b of this.#busy) if (b.first < end && first < b.end) (before ??= []).push(b.done);
		const done = before ? Promise.allSettled(before).then(change) : change();
		if (!done) return;
		const me = { first, end, done }, out = (): void => { this.#busy.delete(me); };
		this.#busy.add(me);
		done.then(out, out);
		return done;
	}

	write(off: number, views: Uint8Array[]): MaybePromise<void> {
		const j = new Job(off, views);
		return this.#inOrder(off, j.len, () => (off % BLOCK || j.len % BLOCK ? this.#unaligned(j) : this.#write(j)));
	}

	#write(j: Job): MaybePromise<void> {
		return this.#change((s) => {
			if (this.#keeper!.making) return this.#keeper!.makeSpace();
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
		await this.#write(new Job(lo, [data]));
	}

	/** The blocks that are completely in the range become empty. `always`: this is a change of the content, also if this disk has no data there (for layer.ts). */
	discard(off: number, len: number, always = false): MaybePromise<void> {
		return this.#inOrder(off, len, () => this.#discard(off, len, always));
	}

	#discard(off: number, len: number, always = false): MaybePromise<void> {
		const first = Math.ceil(off / BLOCK), end = Math.floor((off + len) / BLOCK);
		if (end <= first) return;
		const c = this.store.map.next(Math.floor(first / CLUSTER_BLOCKS));
		if (!always && (c < 0 || c * CLUSTER_BLOCKS >= end)) return;
		return this.#change((s) => {
			const room = s.reserveLog(UNIT);
			if (room !== true) return room;
			s.trim(first, end - first);
			return null;
		});
	}

	writeZeroes(off: number, len: number): MaybePromise<void> {
		return this.#inOrder(off, len, () => (off % BLOCK || len % BLOCK ? this.#zeroEdges(off, len) : this.#discard(off, len)));
	}

	async #zeroEdges(off: number, len: number): Promise<void> {
		const end = off + len, lo = Math.min(end, Math.ceil(off / BLOCK) * BLOCK), hi = Math.max(lo, Math.floor(end / BLOCK) * BLOCK);
		if (lo > off) await this.#unaligned(new Job(off, [new Uint8Array(lo - off)]));
		await this.#discard(lo, hi - lo);
		if (end > hi) await this.#unaligned(new Job(hi, [new Uint8Array(end - hi)]));
	}

	/** Everything written before this call survives a power cut after it completes. */
	flush(): MaybePromise<void> {
		if (this.#busy.size) return Promise.all(Array.from(this.#busy, b => b.done)).then(() => this.#flushLog());
		return this.#flushLog();
	}

	#flushLog(): MaybePromise<void> {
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
				store.writeSuper({ gen: nextGen(store.super.gen) });
				this.#sealed = false;
			}
			return step(store);
		} catch (e) {
			if (isFull(e) && !this.#filling) return this.keeper.makeSpace();
			throw this.#fail(e);
		}
	}

	async #waitChange(step: Step, touch: boolean, wait: Promise<unknown> | null): Promise<void> {
		while (wait) {
			try {
				await wait;
			} catch (e) {
				if (!isFull(e) || this.#filling) throw this.#fail(e);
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

	/** For a machine snapshot and an export: make all writes durable now. The next write changes `gen` first, so the result names this content only. */
	seal(): Point {
		this.#flushSeal();
		this.#sealed = true;
		return this.point;
	}

	/** The same for a full host: `done` settles when the writes are durable, with the space of the reserve. */
	sealLater(): { point: Point; done: Promise<void> } {
		try {
			return { point: this.seal(), done: Promise.resolve() };
		} catch (e) {
			if (this.failed || !isFull(e)) throw e;
		}
		this.#sealed = true;
		return { point: this.point, done: this.keeper.urgent(() => this.#flushSeal(), false) };
	}

	#flushSeal(): void {
		if (this.failed) throw this.failed;
		this.store.flushLog();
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
			if (!k.closed && (k.store.sinceCkpt || k.store.segs.confirmed)) await k.checkpoint().then(() => k.secure()).then(() => k.store.shorten()).catch(() => {});
		}
		// The pool can make files now. Its handles must not be open when the next session starts.
		await k?.store.segs.settled();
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

	info(): DiskInfo { return this.keeper.info(); }
}
