// SPDX-License-Identifier: 0BSD
// Keeper: the work that the guest does not ask for. It writes checkpoints,
// gives space back to the host, and finds space when the host is full.

import { NO_FILE, errorName, isFull, writeFully, type Backend, type SyncFile } from "./backend.ts";
import { writeCkpt } from "./ckpt.ts";
import { Collector, type CollectLimits } from "./collect.ts";
import { CKPT, BLOCK, MAX_RECORD, RESERVE } from "./format.ts";
import { COLD_BUF, LOG_BUF, type Store } from "./log.ts";
import { Reader } from "./read.ts";

/** What a disk tells its owner. */
export type DiskEvent =
	/** `ok`: normal. `low`: the host is full, and the guest uses the reserve. `stalled`: the writes of the guest wait. */
	| { type: "space"; state: Space }
	/** The disk is damaged or its files do not work. After a failed write or flush, all writes fail. */
	| { type: "error"; error: Error };

export type Space = "ok" | "low" | "stalled";

export type DiskInfo = Record<string, number>;

export interface KeeperOptions {
	onEvent?: (e: DiskEvent) => void;
	/** Bytes of log between checkpoints. A large map makes it larger. */
	ckptBytes?: number;
	/** When to collect: when the guest is idle, and when it is busy. */
	idle?: Partial<CollectLimits>;
	busy?: Partial<CollectLimits>;
	/** A wait of some milliseconds, for tests without a clock. */
	delay?: (ms: number) => Promise<void>;
}

/** The files of a disk that are not segments. */
export interface Files {
	ckpts: SyncFile[];
	/** A file that only takes space. The disk gives this space to itself when the host is full. */
	reserve: SyncFile;
}

/** The newest checkpoint: its number, its file, its size, and whether it is durable. */
export interface CkptState {
	id: number;
	slot: number;
	size: number;
	safe: boolean;
}

/** For a full host: the one segment with the most garbage. */
const ONE: CollectLimits = { garbageBytes: 0, garbagePart: 0, segmentPart: 0.03, victims: 1 };

export class Keeper {
	readonly be: Backend;
	readonly store: Store;
	readonly reader: Reader;
	readonly collector: Collector;
	readonly files: Files;
	readonly ckpt: CkptState;
	space: Space = "ok";
	/** The name of a checkpoint file is perhaps not durable. No checkpoint can go over the other one before it is. */
	newFiles = false;
	/** Readers of old locations (an export): segments must keep their content. */
	holds = 0;
	closed = false;
	#o: KeeperOptions;
	/** Parts of the reserve that are there: 0, 1 or 2. */
	#reserve: number;
	/** The flush before a checkpoint: in progress, or complete. */
	#early: Promise<unknown> | null = null;
	#ready = false;
	#work: Promise<boolean> | null = null;
	#making: Promise<void> | null = null;
	#wake: () => void = () => {};
	/** Steps that wait for the complete reserve. */
	#urgent: ((last: boolean) => Promise<boolean>)[] = [];

	constructor(be: Backend, store: Store, files: Files, ckpt: CkptState, o: KeeperOptions) {
		this.be = be;
		this.store = store;
		this.files = files;
		this.ckpt = ckpt;
		this.#o = o;
		const have = files.reserve.getSize();
		this.#reserve = have >= this.#parts(2) ? 2 : have >= this.#parts(1) ? 1 : 0;
		this.reader = new Reader(store);
		this.collector = new Collector(store, this.reader);
		store.segs.onReclaim = () => {
			store.stats.reclaimed++;
			this.reader.forget();
		};
		store.segs.onNames = () => { this.newFiles &&= files.ckpts.includes(NO_FILE); };
		store.segs.suspectFree();
		store.segs.prepare().catch(() => {});
	}

	emit(e: DiskEvent): void {
		this.#o.onEvent?.(e);
	}

	// --- checkpoints -------------------------------------------------------------

	#limit(): number {
		return Math.max(this.#o.ckptBytes ?? 64 * 1048576, 16 * this.ckpt.size);
	}

	/** The log since the newest checkpoint is long. The guest does not wait for the name of a new file: then only maintain() writes a checkpoint. */
	get due(): boolean {
		return !this.newFiles && this.store.sinceCkpt >= this.#limit();
	}

	/** Write a checkpoint. The log head must not be between two segments: call reserveLog() before, in the same step. */
	checkpointNow(): void {
		const s = this.store, { segs } = s, { ckpt, files } = this, id = ckpt.id + 1, slot = 1 - ckpt.slot;
		// The checkpoint has the place behind the LINK, so a start would not find the next segment.
		if (s.log.next >= 0) throw new Error("a checkpoint between two segments");
		if (this.newFiles) throw new Error("a checkpoint before the name of its file is durable");
		// Segments.born has 31 bits for a checkpoint, and a record has 48 bits for its number.
		if (id >= 2 ** 31 - 1 || s.seq >= 2 ** 48 - 2 ** 32) throw new Error("the disk has no more numbers for checkpoints or records: export it, and import it as a new one");
		s.flushLog();
		s.flushCold();
		// Keep one durable checkpoint while the other slot changes.
		this.secure();
		for (const i of this.collector.dead()) segs.deadAt[i] ||= id;
		this.reader.forgetWindow();
		const file = files.ckpts[slot]!, size = writeCkpt(s, file, id);
		ckpt.size = size;
		segs.nextCkpt = id + 1;
		ckpt.id = id;
		ckpt.slot = slot;
		ckpt.safe = true;
		segs.confirmed = false;
		this.#ready = false;
		s.sinceCkpt = 0;
	}

	/** Make the newest checkpoint durable. */
	secure(): void {
		if (this.ckpt.safe) return;
		this.files.ckpts[this.ckpt.slot]!.flush();
		this.store.stats.fileFlushes++;
		this.ckpt.safe = true;
	}

	/**
	 * Before checkpointNow(): flush the data on a different thread, so that
	 * the guest can run during the most part of the work. Null: go on now.
	 */
	early(): Promise<unknown> | null {
		if (this.#ready) return null;
		return this.#early ??= this.store.flushAllLater()?.then(() => { this.#ready = true; }).finally(() => { this.#early = null; }) ?? null;
	}

	/** Write a checkpoint when the log permits it. A full host is an error here. */
	async checkpoint(): Promise<void> {
		await this.early();
		await this.#withRoom(() => this.checkpointNow());
	}

	/** Run a step when the log head is not between two segments. No other work can run between the look at the head and the step. `ckpt`: the step writes a checkpoint. */
	async #withRoom<T>(step: () => T, ckpt = true): Promise<T> {
		for (;;) {
			if (this.closed) throw new Error("the disk is closed");
			if (this.newFiles && ckpt) {
				const { ckpts } = this.files, i = ckpts.indexOf(NO_FILE), f = i < 0 ? null : await this.be.open(CKPT[i]!, true);
				if (this.closed) f?.close();
				else if (f) ckpts[i] = f;
				else await this.be.syncNames().then(() => { this.newFiles = false; });
				continue;
			}
			const room = this.store.reserveLog(0);
			if (room === true) return step();
			await room;
		}
	}

	// --- space ---------------------------------------------------------------------

	#setSpace(state: Space): void {
		if (this.space === state) return;
		this.space = state;
		this.emit({ type: "space", state });
	}

	/** The owner made space on the host: try again now. */
	retry(): void {
		this.#wake();
	}

	/** A write that waited is complete. */
	moved(): void {
		if (this.space === "stalled") this.#setSpace("low");
	}

	/**
	 * Run a step that needs space for the end of the log and a checkpoint. On
	 * a full host the writes of the guest wait, but this step gets the second
	 * part of the reserve, and the space of each segment that becomes empty.
	 * Only if nothing more can become empty, the full host is an error.
	 */
	async urgent<T>(step: () => T, ckpt = true): Promise<T> {
		const run = (): Promise<T> => this.#withRoom(step, ckpt);
		try {
			return await run();
		} catch (e) {
			if (!isFull(e)) throw e;
		}
		return new Promise<T>((done, fail) => {
			const u = (last: boolean): Promise<boolean> => run().then((x) => { done(x); return true; }, (e) => {
				if (isFull(e) && !last) return false;
				fail(e);
				return true;
			});
			const again = (): Promise<void> => this.makeSpace().then(() => (this.#urgent.includes(u) ? again() : undefined));
			this.#urgent.push(u);
			this.#wake();
			again().catch(fail);
		});
	}

	async #runUrgent(last: boolean): Promise<void> {
		for (const u of [...this.#urgent]) if (await u(last)) this.#urgent = this.#urgent.filter((x) => x !== u);
	}

	/** The reserve is in use for makeSpace() now: a write of the guest must not take its space. */
	get making(): boolean {
		return this.#making !== null;
	}

	/** The host is full: use the reserve, collect, or wait. When this resolves, the caller tries again. */
	makeSpace(): Promise<void> {
		return this.#making ??= this.#findSpace().finally(() => { this.#making = null; });
	}

	/**
	 * The reserve has two parts. The guest can use the first one, after a
	 * report. The second one is only for this work: without it a full host
	 * has no space for the end of the log and a checkpoint, and thus the disk
	 * could not give back a segment, even if all of them hold garbage. So the
	 * guest continues only after the second part is there again.
	 */
	async #findSpace(): Promise<void> {
		const { stats } = this.store;
		// The housekeeping also uses the reserve. It does not start again before this work is complete.
		while (this.#work) await this.#work.catch(() => {});
		if (this.closed) return;
		if (this.#reserve === 2) {
			this.#setSpace("low");
			await this.#resize(1);
			await this.#runUrgent(false);
			if (!this.#urgent.length) return;
		}
		while (!this.closed) {
			const before = stats.reclaimed;
			await this.#resize(0);
			await this.#runUrgent(false);
			try {
				// First what needs no copy: without its space, the copies can be too large for the host.
				await this.#empty(!this.holds && this.collector.dead().length ? [] : this.collector.pick(ONE), undefined, false);
			} catch (e) {
				if (this.closed) return;
				if (errorName(e) === "CorruptDiskError") {
					// The collector does not take this segment again. The next one can still give space.
					this.emit({ type: "error", error: e as Error });
					continue;
				}
				if (!isFull(e)) throw e;
			}
			const ready = await this.#resize(1), more = stats.reclaimed > before;
			if (ready && more && !this.#urgent.length || this.closed) return;
			if (more) continue;
			if (this.#urgent.length) {
				await this.#resize(0);
				await this.#runUrgent(true);
				continue;
			}
			this.#setSpace("stalled");
			await Promise.race([(this.#o.delay ?? sleep)(1000), new Promise<void>((r) => { this.#wake = r; })]);
			if (ready && !this.#urgent.length) return;
		}
	}

	/** A part has space for the live data of one segment. And there is space for both buffers, whose data must be in the files before a segment can become empty. */
	#parts(n: number): number {
		return n && n * this.store.segBytes + Math.max(this.store.segBytes / 4, LOG_BUF + COLD_BUF + 2 * MAX_RECORD);
	}

	/** Bytes of the reserve with 0, 1 or 2 of its parts: also for two checkpoints. */
	#reserveBytes(parts: number): number {
		return parts && this.#parts(parts) + 2 * this.ckpt.size;
	}

	/** Give the reserve this many parts. The result is false if the host has no space for them, or if the disk closed. */
	async #resize(parts: number): Promise<boolean> {
		if (this.closed) return false;
		const f = this.files.reserve, size = this.#reserveBytes(parts), have = f.getSize();
		if (parts > this.#reserve) {
			try {
				// A host can give a length without space on the medium. The part for the end of the log and a checkpoint has real data.
				const real = Math.min(size, LOG_BUF + MAX_RECORD + 2 * this.ckpt.size), zeros = new Uint8Array(65536);
				for (let at = this.#reserve ? real : 0; at < real; at += zeros.length) writeFully(f, zeros.subarray(0, Math.min(zeros.length, real - at)), at);
				f.truncate(size);
				this.#reserve = parts;
				return true;
			} catch (e) {
				if (!isFull(e)) throw e;
				if (this.#reserve) return false;
			}
		} else if (parts === this.#reserve && (parts || !have)) return true;
		this.#reserve = Math.min(this.#reserve, parts);
		f.truncate(this.#reserveBytes(this.#reserve));
		// The host gives the quota back only when the handle closes.
		f.close();
		const again = await this.be.open(RESERVE, true).catch((e) => { if (!isFull(e)) throw e; return NO_FILE; });
		if (this.closed) {
			again.close();
			return false;
		}
		this.files.reserve = again;
		return parts === this.#reserve;
	}

	/** Take the complete reserve if the host has space for it. */
	async takeReserve(): Promise<void> {
		if (this.#reserve === 2) return;
		const all = await this.#resize(2);
		if (!all && !this.#reserve) await this.#resize(1);
		if (!this.closed) this.#setSpace(all ? "ok" : "low");
	}

	/** Copy the live data out of the victims, and give back all segments without live data. */
	async #empty(victims: number[], pause: () => Promise<void> = async () => {}, join = true): Promise<void> {
		const { segs } = this.store;
		if (victims.length) await this.collector.run(victims, pause, join);
		for (let dead = this.collector.dead(); dead.length && !this.holds;) {
			// A segment becomes empty only when neither of the two checkpoints needs it.
			const ready = dead.filter((i) => segs.deadAt[i] && segs.deadAt[i]! < this.ckpt.id);
			// The ones that are ready go first: a full host can need their space for the next checkpoint.
			if (!ready.length) await this.checkpoint();
			// If a power cut takes the newest checkpoint away, the one that it replaced comes back, and it can need them.
			else this.secure();
			for (const i of ready) {
				if (this.holds) return;
				await segs.reclaim(i);
			}
			dead = dead.filter((i) => !ready.includes(i));
		}
	}

	// --- housekeeping ----------------------------------------------------------------

	/**
	 * Collect garbage, write a checkpoint after a long log, and empty old
	 * files. `idle` means that the guest does nothing now. `pause` lets the
	 * requests of the guest run, but it must not wait for one of them: that
	 * request can wait for this work. The result is true if there can be more to do.
	 */
	maintain(idle: boolean, pause?: () => Promise<void>): Promise<boolean> {
		return this.#work ??= this.#maintain(idle, pause).finally(() => { this.#work = null; });
	}

	async #maintain(idle: boolean, pause?: () => Promise<void>, retry = true): Promise<boolean> {
		if (this.closed || this.#making) return false;
		const s = this.store, seg = s.segBytes, dead = this.holds ? 0 : this.collector.dead().length;
		// The rest of the reserve is enough to empty one segment, not some of them at the same time.
		const full = this.space !== "ok", skipped = this.collector.bad.size;
		const limits: CollectLimits = full ? { ...ONE, segmentPart: idle ? ONE.segmentPart : 0.2 } : idle
			? { garbageBytes: seg, garbagePart: 0.1, segmentPart: 0.2, victims: 8, ...this.#o.idle }
			: { garbageBytes: 16 * seg, garbagePart: 0.5, segmentPart: 0.5, victims: 4, ...this.#o.busy };
		try {
			const victims = this.collector.pick(limits);
			// Data in the files survives the end of the tab, data in the buffer does not.
			if (idle) s.drain(s.log);
			if (victims.length || dead > (idle || full ? 0 : 8)) await this.#empty(victims, pause, !full);
			else if (s.sinceCkpt > this.#limit() / 8 ? idle || this.newFiles : idle && s.segs.confirmed) await this.checkpoint();
			if (!idle) return false;
			await this.takeReserve();
			return !await s.segs.sweep(8) || victims.length > 0;
		} catch (e) {
			if (isFull(e) || this.closed) return false;
			if (errorName(e) !== "CorruptDiskError") throw e;
			this.emit({ type: "error", error: e as Error });
			// The next step can collect another segment after this one was set aside.
			if (this.collector.bad.size > skipped) return true;
			if (!idle || !retry) return false;
			const seq = s.seq;
			await (this.#o.delay ?? sleep)(300);
			// New writes or space recovery take priority over the idle retry.
			if (s.seq !== seq) return false;
			return this.#maintain(idle, pause, false);
		}
	}

	/** Wait for the housekeeping in progress. */
	async settle(): Promise<void> {
		while (this.#work) await this.#work.catch(() => {});
	}

	/** Numbers for the page, the tests and the benchmarks. */
	info(): DiskInfo {
		const { store: s, reader, collector, ckpt } = this, { segs, map } = s, inUse = segs.state.subarray(0, segs.count).reduce((n, x) => n + x, 0);
		return {
			size: s.super.size, liveBytes: map.blocks * BLOCK, storedBytes: segs.bytes + ckpt.size, garbage: collector.garbage(),
			segments: inUse, pool: segs.count, openFiles: segs.openCount, mapBytes: map.bytes, refs: map.refs, checkpoint: ckpt.id, ckptSize: ckpt.size,
			...s.stats, reads: reader.reads, readBytes: reader.bytes, cacheHits: reader.hits,
		};
	}

	close(): void {
		this.closed = true;
		this.store.segs.close();
		this.#wake();
		void this.#runUrgent(true);
	}
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
