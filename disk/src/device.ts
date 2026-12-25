// SPDX-License-Identifier: 0BSD
// A SegDisk as a block device of an unkernel machine: the BlockDevice
// interface of its SDK (js/core/block.ts), without an import of the SDK.
// It also decides when the disk does its housekeeping.

import type { MaybePromise, SegDisk } from "./disk.ts";
import { retain, retire, sameContents } from "./points.ts";
import type { RetainedMap } from "./retained.ts";
import { Hold } from "./hold.ts";
import { sizeOf } from "./views.ts";
import { BLOCK } from "./format.ts";
import type { Source } from "./moment.ts";

/** Flags of a block device (js/core/block.ts). */
const F_FLUSH = 2, F_DISCARD = 4, F_WRITE_ZEROES = 8;

/** The guest is idle after this time without a request, in ms. */
const IDLE = 300;
/** Time between two looks at a busy disk, in ms. */
const BUSY = 1000;

/** What the device needs of a disk: a SegDisk, or a layer over a file of the user (layer.ts). */
export type GuestDisk = Pick<SegDisk, "name" | "size" | "point" | "read" | "write" | "discard" | "writeZeroes" | "flush" | "sealLater" | "maintain" | "retry" | "info" | "stop" | "close"> & (SegDisk | Source) & {
	sameRetainedContents?(saved: RetainedMap): Promise<boolean>;
};

export interface DeviceState {
	name: string;
	identity: string;
	gen: number;
	point?: string;
}

export class SegDevice<D extends GuestDisk = SegDisk> {
	readonly disk: D;
	#equal?: { live: number; saved: number };
	readonly flags = F_FLUSH | F_DISCARD | F_WRITE_ZEROES;
	readonly blockSize = BLOCK;
	readonly persistent = true;
	readonly readOnly = false;
	/** The first changes of a guest that goes on from a save wait. */
	readonly hold = new Hold();
	/** Flushes that started, and the newest one that completed. */
	flushSeq = 0;
	#flushed = 0;
	#waiters: { after: number; done: () => void }[] = [];
	#timer: ReturnType<typeof setTimeout> | null = null;
	/** Requests so far, and the count at the last look of the housekeeping. */
	#requests = 0;
	#seen = 0;
	#closed = false;
	#onEnd: () => void;

	constructor(disk: D, onEnd: () => void = () => {}) {
		this.disk = disk;
		this.#onEnd = onEnd;
		this.#plan(IDLE);
	}

	get size(): number {
		return this.disk.size;
	}

	read(off: number, views: Uint8Array[]): MaybePromise<void> {
		this.#touch();
		return this.disk.read(off, views);
	}

	write(off: number, views: Uint8Array[]): MaybePromise<void> {
		this.#touch();
		return this.hold.pass(sizeOf(views), () => this.disk.write(off, views));
	}

	discard(off: number, len: number): MaybePromise<void> {
		this.#touch();
		return this.hold.pass(0, () => this.disk.discard(off, len));
	}

	writeZeroes(off: number, len: number): MaybePromise<void> {
		this.#touch();
		return this.hold.pass(0, () => this.disk.writeZeroes(off, len));
	}

	flush(): MaybePromise<void> {
		this.#touch();
		// Its number is the one of the request, and not of the moment when it goes on.
		const seq = ++this.flushSeq;
		return this.hold.pass(0, () => this.#flush(seq));
	}

	#flush(seq: number): MaybePromise<void> {
		const wait = this.disk.flush();
		if (wait) return wait.then(() => this.#done(seq));
		this.#done(seq);
	}

	#done(seq: number): void {
		if (seq <= this.#flushed) return;
		this.#flushed = seq;
		if (!this.#waiters.length) return;
		const ready = this.#waiters.filter((w) => w.after < seq);
		this.#waiters = this.#waiters.filter((w) => w.after >= seq);
		for (const w of ready) w.done();
	}

	/** Resolves after a flush that started after flush number `after` is complete. */
	whenFlushed(after: number): Promise<void> {
		if (this.#flushed > after) return Promise.resolve();
		return new Promise((done) => this.#waiters.push({ after, done }));
	}

	// --- machine snapshots -------------------------------------------------------

	/** The SDK starts a snapshot only on a disk with the same identity and generation (see SegDisk.point). A guest knows the size of its disk, so the size is a part of the identity. */
	snapshotState(): DeviceState {
		// A failed generation flush can leave a newer number on disk.
		if (this.#top.failed) throw this.#top.failed;
		const { id, gen } = this.disk.point;
		const equal = this.#equal;
		return { name: this.disk.name, identity: `seglog ${id} ${this.disk.size}`, gen: equal?.live === gen ? equal.saved : gen };
	}

	snapshotSeal(): { state: DeviceState; done: Promise<void> } {
		const { done } = this.disk.sealLater();
		this.#equal = undefined;
		return { state: this.snapshotState(), done };
	}

	get #top(): SegDisk {
		return ("top" in this.disk ? this.disk.top : this.disk) as SegDisk;
	}

	async retainSnapshotPoint(state: DeviceState): Promise<string> {
		const key = await retain(this.#top);
		const now = this.snapshotState();
		if (now.gen !== state.gen || now.identity !== state.identity) throw new Error("the sealed disk changed");
		return key;
	}

	async collectSnapshotPoints(roots: ReadonlySet<string>): Promise<void> {
		retire(this.#top, roots);
	}

	async openSnapshotPoint(saved: Readonly<DeviceState>) {
		const live = this.snapshotState();
		if (!saved.point || saved.identity !== live.identity || saved.gen >= live.gen) return null;
		if (!await sameContents(this.#top, saved.gen, saved.point, this.disk.sameRetainedContents?.bind(this.disk))) return null;
		// Only this handle reports the equivalent generation. A write changes it at once.
		return {
			activate: () => {
				if (this.disk.point.gen !== live.gen) throw new Error("the disk changed during recovery");
				this.#equal = { live: live.gen, saved: saved.gen };
			},
			close() {},
		};
	}

	// --- housekeeping --------------------------------------------------------------

	#touch(): void {
		this.#requests++;
		if (!this.#timer) this.#plan(BUSY);
	}

	/** At most one timer runs. After the housekeeping has no more work, no timer runs until the next request. */
	#plan(ms: number): void {
		if (this.#closed) return;
		this.#timer = setTimeout(() => {
			this.#look().catch(() => {});
		}, ms);
		// In Node, the timer alone does not keep the process alive.
		(this.#timer as { unref?: () => void }).unref?.();
	}

	async #look(): Promise<void> {
		const idle = this.#requests === this.#seen;
		this.#seen = this.#requests;
		let more = true;
		try {
			more = await this.disk.maintain(idle, idle ? this.#pause : undefined) || !idle;
		} finally {
			this.#timer = null;
			if (more || this.#requests !== this.#seen) this.#plan(idle && this.#requests === this.#seen ? 0 : IDLE);
		}
	}

	/** Between two steps of the collector: let requests run, and wait longer while the guest works. */
	#pause = async (): Promise<void> => {
		for (;;) {
			const n = this.#requests;
			await new Promise<void>((r) => setTimeout(r, n === this.#seen ? 0 : 20));
			if (this.#requests === n) return;
			this.#seen = -1;
		}
	};

	// --- the end ---------------------------------------------------------------------

	/** For the owner of the machine: everything durable, a checkpoint, and the files closed. */
	async stop(): Promise<void> {
		this.#end();
		await this.disk.stop();
	}

	/** The same without a wait: the writes are durable, and the next open replays the log. */
	close(): void {
		this.#end();
		this.disk.close();
	}

	#end(): void {
		if (!this.#closed) this.#onEnd();
		this.#closed = true;
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}
}
