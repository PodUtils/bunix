// SPDX-License-Identifier: 0BSD
// Keeper: the work that the guest does not ask for. It writes checkpoints,
// gives space back to the host, and finds space when the host is full.

import { errorName, isFull, type Backend, type SyncFile } from "./backend.ts";
import { writeCkpt } from "./ckpt.ts";
import { Collector, type CollectLimits } from "./collect.ts";
import { RESERVE } from "./format.ts";
import type { Store } from "./log.ts";
import { Reader } from "./read.ts";

/** What a disk tells its owner. */
export type DiskEvent =
	/** `ok`: normal. `low`: the host is full, and the disk uses its reserve. `stalled`: the writes of the guest wait. */
	| { type: "space"; state: Space }
	/** The disk is damaged or its files do not work. After a failed write or flush, all writes fail. */
	| { type: "error"; error: Error };

export type Space = "ok" | "low" | "stalled";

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

export class Keeper {
	readonly be: Backend;
	readonly store: Store;
	readonly reader: Reader;
	readonly collector: Collector;
	readonly files: Files;
	readonly ckpt: CkptState;
	space: Space = "ok";
	/** Readers of old locations (an export): segments must keep their content. */
	holds = 0;
	closed = false;
	#o: KeeperOptions;
	#reserved: boolean;
	#work: Promise<boolean> | null = null;
	#making: Promise<void> | null = null;
	#wake: () => void = () => {};

	constructor(be: Backend, store: Store, files: Files, ckpt: CkptState, o: KeeperOptions) {
		this.be = be;
		this.store = store;
		this.files = files;
		this.ckpt = ckpt;
		this.#o = o;
		this.#reserved = files.reserve.getSize() > 0;
		this.reader = new Reader(store);
		this.collector = new Collector(store, this.reader);
		store.segs.onReclaim = () => {
			store.stats.reclaimed++;
			this.reader.forget();
		};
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

	/** The log since the newest checkpoint is long. */
	get due(): boolean {
		return this.store.sinceCkpt >= this.#limit();
	}

	/** Write a checkpoint. The log head must not be between two segments: call reserveLog() before. */
	checkpointNow(): void {
		const s = this.store, { segs } = s, { ckpt, files } = this, id = ckpt.id + 1, slot = 1 - ckpt.slot;
		s.flushLog();
		s.flushCold();
		// The next checkpoint destroys the older one, so the newer one must be durable.
		if (!ckpt.safe) files.ckpts[ckpt.slot]!.flush();
		ckpt.safe = true;
		for (const i of this.collector.dead()) segs.deadAt[i] ||= id;
		this.reader.forgetWindow();
		ckpt.size = writeCkpt(s, files.ckpts[slot]!, id);
		ckpt.id = id;
		ckpt.slot = slot;
		s.sinceCkpt = 0;
	}

	/** Write a checkpoint when the log permits it. A full host is an error here. */
	async checkpoint(): Promise<void> {
		for (;;) {
			const room = this.store.reserveLog(0);
			if (room === true) break;
			await room;
		}
		this.checkpointNow();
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

	/** The host is full: use the reserve, collect, or wait. When this resolves, the caller tries again. */
	makeSpace(): Promise<void> {
		return this.#making ??= this.#findSpace().finally(() => { this.#making = null; });
	}

	async #findSpace(): Promise<void> {
		const { stats } = this.store, before = stats.reclaimed, had = this.#reserved;
		if (had) {
			this.#reserved = false;
			this.#setSpace("low");
			// The host gives the quota back only when the handle closes.
			this.files.reserve.truncate(0);
			this.files.reserve.close();
			this.files.reserve = await this.be.open(RESERVE, true);
		}
		try {
			while (this.#work) await this.#work.catch(() => {});
			await this.#empty(this.collector.pick({ garbageBytes: 0, garbagePart: 0, segmentPart: 0.03, victims: 1 }));
		} catch (e) {
			if (!isFull(e)) throw e;
		}
		if (this.closed || had || stats.reclaimed > before) return;
		this.#setSpace("stalled");
		await Promise.race([(this.#o.delay ?? sleep)(1000), new Promise<void>((r) => { this.#wake = r; })]);
	}

	/** Take the reserve again if the host has space for it. */
	takeReserve(): void {
		if (this.#reserved) return;
		try {
			this.files.reserve.truncate(Math.round(this.store.segBytes * 1.25));
			this.#reserved = true;
			this.#setSpace("ok");
		} catch {}
	}

	/** Copy the live data out of the victims, and give back all segments without live data. */
	async #empty(victims: number[], pause: () => Promise<void> = async () => {}): Promise<void> {
		const { segs } = this.store;
		if (victims.length) await this.collector.run(victims, pause);
		const dead = this.collector.dead();
		if (!dead.length || this.holds) return;
		// A segment becomes empty only when neither of the two checkpoints needs it.
		while (dead.some((i) => !segs.deadAt[i] || segs.deadAt[i]! >= this.ckpt.id)) await this.checkpoint();
		for (const i of dead) {
			if (this.holds) return;
			await segs.reclaim(i);
		}
	}

	// --- housekeeping ----------------------------------------------------------------

	/**
	 * Collect garbage, write a checkpoint after a long log, and empty old
	 * files. `idle` means that the guest does nothing now. `pause` lets the
	 * requests of the guest run. The result is true if there can be more to do.
	 */
	maintain(idle: boolean, pause?: () => Promise<void>): Promise<boolean> {
		return this.#work ??= this.#maintain(idle, pause).finally(() => { this.#work = null; });
	}

	async #maintain(idle: boolean, pause?: () => Promise<void>): Promise<boolean> {
		if (this.closed || this.#making) return false;
		const s = this.store, seg = s.segBytes, dead = this.holds ? 0 : this.collector.dead().length;
		const limits: CollectLimits = idle
			? { garbageBytes: seg, garbagePart: 0.1, segmentPart: 0.2, victims: 8, ...this.#o.idle }
			: { garbageBytes: 16 * seg, garbagePart: 0.5, segmentPart: 0.5, victims: 4, ...this.#o.busy };
		try {
			const victims = this.collector.pick(limits);
			// Data in the files survives the end of the tab, data in the buffer does not.
			if (idle) s.drain(s.log);
			if (victims.length || dead > (idle ? 0 : 8)) await this.#empty(victims, pause);
			else if (idle && s.sinceCkpt > this.#limit() / 8) await this.checkpoint();
			if (!idle) return false;
			this.takeReserve();
			return !await s.segs.sweep(8) || victims.length > 0;
		} catch (e) {
			if (isFull(e) || this.closed) return false;
			if (errorName(e) !== "CorruptDiskError") throw e;
			this.emit({ type: "error", error: e as Error });
			return true;
		}
	}

	/** Wait for the housekeeping in progress. */
	async settle(): Promise<void> {
		while (this.#work) await this.#work.catch(() => {});
	}

	close(): void {
		this.closed = true;
		this.store.segs.close();
		this.#wake();
	}
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
