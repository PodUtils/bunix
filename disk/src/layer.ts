// SPDX-License-Identifier: 0BSD
// A disk whose old content stays in a file of the user (the base), and whose
// changes go to a SegDisk in the storage of the browser (the top). Nothing
// writes to the base.
//
// A bit for each block of the base says that the top has the newer content
// of it: data, or nothing if the block is empty now. The bits are on the top
// too, far behind the size that the guest sees, with a header that names the
// base. Order of a change: first the data, then its bit in memory, and at a
// flush the bits before the flush of the top. The top keeps the order of its
// writes in a crash. So after a crash a bit never comes without its data; data
// without its bit belongs to a write that no flush covered, and the guest
// sees the base again.
//
// A read that fails because the file is gone does not fail for the guest: it
// waits until the owner gives the same file again (attach()), or closes the
// disk.

import { CorruptDiskError, errorName, type Home } from "./backend.ts";
import { Bits, PAGE_CLUSTERS, maskOf } from "./bits.ts";
import type { MaybePromise, SegDisk } from "./disk.ts";
import type { DiskInfo } from "./keeper.ts";
import { BLOCK, CLUSTER, CLUSTER_BLOCKS, popcount } from "./format.ts";
import { openDisk, type DiskSpec, type OpenOptions } from "./home.ts";
import { BITS, FAR, PAGES, TOP, encodeHead, headOf, type Head } from "./layer-head.ts";
import { sameLayer } from "./layer-point.ts";
import type { RetainedMap } from "./retained.ts";
import { fix, type Moment, type Source } from "./moment.ts";
import type { Base } from "./pack-file.ts";
import { LAYER } from "./slots.ts";
import type { Point } from "./super.ts";
import { copyIn, sizeOf } from "./views.ts";

export interface LayerOptions extends OpenOptions {
	/** The file of the base cannot be read now: requests wait. */
	onLost?: (e: Error) => void;
}

/** The file is not the one that this disk lies on, or it changed. */
export class OtherBaseError extends Error {
	override name = "OtherBaseError";
}

export class LayerDisk implements Source {
	readonly top: SegDisk;
	#base: Base;
	#head: Head;
	/** The bits: the top has the newer content of this block of the base. */
	#cut = new Bits();
	/** Blocks that perhaps changed after the moment of a save that will replace the base. */
	#since: Bits | null = null;
	/** Another base will come: set the bit for each change, also where this base has nothing. */
	#all = false;
	/** Changes that wait for something. */
	#running = new Set<{ first: number; end: number }>();
	/** Reads that are not complete. */
	#reading = new Set<Promise<unknown>>();
	/** Writes of bits that are not complete. */
	#busy = new Set<Promise<unknown>>();
	/** Reads of the base wait for this. */
	#gate: { wait: Promise<void>; open: () => void } | null = null;
	#closed = false;
	/** The user goes on without the damaged parts of the file. */
	#without = false;
	/** From the start of a save to its end. */
	#saving = false;
	/** A save stopped while it put its file in place, so either of two files can be there. */
	#unsure = false;
	/** The first write of the header is on its way. The changes of the guest come after it. */
	#first: Promise<void> | null = null;
	/** Changes that are not complete. A flush must see their errors. */
	#pending = new Set<{ first: number; end: number; done: Promise<void> }>();
	#onLost: (e: Error) => void;

	private constructor(top: SegDisk, base: Base, head: Head, onLost: (e: Error) => void) {
		this.top = top;
		this.#base = base;
		this.#head = head;
		this.#onLost = onLost;
	}

	/** Open the changes of a machine on their base, or make them with `spec.create`. `spec.size`: the disk becomes larger if it has less. */
	static async open(home: Home, spec: DiskSpec, base: Base, { onLost = () => {}, onEvent, ...o }: LayerOptions = {}): Promise<{ disk: LayerDisk; fresh: boolean }> {
		let full = () => {};
		const stalled = new Promise<void>((r) => { full = r; });
		const size = Math.max(spec.size, base.head.size);
		if (size > FAR || size % BLOCK) throw new Error(`bad disk size ${size}`);
		const { disk: top, fresh } = await openDisk(home, { ...spec, size: 0 }, { ...o, onEvent: (e) => {
			if (e.type === "space" && e.state === "stalled") full();
			onEvent?.(e);
		}, knows: LAYER, check: async (d) => { await headOf(d); }, make: (d) => d.format({
			size: TOP, machine: spec.machine, identity: spec.identity ?? base.head.identity, parent: base.head.point, segment: spec.segment, refuse: LAYER,
			fill: async () => d.write(FAR, [encodeHead(d, { seq: 1, refuse: 0, ignore: 0, base: base.id, next: null, size })]),
		}) });
		try {
			const d = new LayerDisk(top, base, await headOf(top), onLost);
			if (base.id !== d.#head.base && base.id !== d.#head.next) throw new OtherBaseError(`${top.name}: the changes belong to the file ${d.#head.base}, not to ${base.id}`);
			const page = new Uint8Array(BLOCK);
			for (let c = base.next(0); c >= 0; c = base.next((Math.floor(c / PAGE_CLUSTERS) + 1) * PAGE_CLUSTERS)) {
				const p = Math.floor(c / PAGE_CLUSTERS);
				await top.read(BITS + p * BLOCK, [page]);
				d.#cut.load(p, page);
			}
			if (d.#head.next || d.size < size) {
				d.#first = d.#setHead({ base: base.id, next: null, size: Math.max(d.size, size) }).finally(() => { d.#first = null; });
				d.#first.catch(() => {});
				// On a full host the guest starts and reads, with the old size. Its changes wait, as always then.
				await Promise.race([d.#first, stalled]);
			}
			return { disk: d, fresh };
		} catch (e) {
			top.close();
			throw e;
		}
	}

	get name(): string {
		return this.top.name;
	}
	get size(): number {
		return this.#head.size;
	}
	get point(): Point {
		return this.top.point;
	}
	get base(): Base {
		return this.#base;
	}

	sameRetainedContents(saved: RetainedMap): Promise<boolean> {
		return sameLayer(this, saved);
	}

	/** A retained bitmap can use this base while its header names only this file. */
	get recoveryBase(): Base | undefined {
		return this.#head.next === null && !this.#saving ? this.#base : undefined;
	}

	async #setHead(change: Partial<Head>): Promise<void> {
		const head = { ...this.#head, ...change, seq: this.#head.seq + 1 };
		await this.top.write(FAR, [encodeHead(this.top, head)]);
		await this.top.flush();
		this.#head = head;
	}

	// --- the base --------------------------------------------------------------------

	#shut(): void {
		if (this.#gate) return;
		let open = () => {};
		const wait = new Promise<void>((r) => { open = r; });
		this.#gate = { wait, open };
	}

	#open(): void {
		this.#gate?.open();
		this.#gate = null;
	}

	/** The blocks of cluster c in the base, also after its file was away for some time. `of`: the base of an export; after a save it is not the one of the disk. */
	async #load(c: number, use: (data: Uint8Array, mask: number) => void, of?: Base): Promise<void> {
		for (;;) {
			await this.#gate?.wait;
			if (this.#closed) throw new Error(`${this.name}: closed`);
			if (of && of.id !== this.#base.id) return of.load(c, (data) => use(data, of.mask(c)));
			const base = this.#base, mask = base.mask(c);
			if (!mask) return use(new Uint8Array(0), 0);
			try {
				return await base.load(c, (data) => use(data, mask));
			} catch (e) {
				if (errorName(e) === "CorruptDiskError" && this.#without) throw e;
				// Another read found it first, or the file is already there again.
				if (this.#closed || this.#gate || base !== this.#base) continue;
				this.#shut();
				this.#onLost(e as Error);
			}
		}
	}

	/** Parts of the file are damaged, and the user goes on without them: a read of them is an error from now on. */
	goOn(): void {
		this.#without = true;
		this.#open();
	}

	/** The reads wait for the file. */
	get lost(): boolean {
		return this.#gate !== null;
	}

	/** The file is there again. Another file is an OtherBaseError, and the reads still wait. */
	attach(base: Base): void {
		// After a save with an error, one of two files can be there, and the bits are right for both.
		const { base: old, next } = this.#head;
		if (base.id !== this.#base.id && !(this.#all && !this.#saving && (base.id === old || base.id === next))) throw new OtherBaseError(`${this.name}: the file is ${base.id}, not ${this.#base.id}`);
		this.#base = base;
		this.#unsure = this.#without = false;
		this.#open();
	}

	/** The blocks of cluster c that only the base has. */
	baseBlocks(c: number): number {
		return this.#base.mask(c) & ~this.#cut.get(c);
	}

	// --- requests of the guest ---------------------------------------------------------

	/** The top is much larger than what the guest sees. */
	#inside(off: number, len: number): void {
		if (!(Number.isSafeInteger(off) && Number.isSafeInteger(len) && off >= 0 && len >= 0 && off + len <= this.size)) throw new RangeError(`${this.name}: no bytes ${off} to ${off + len}`);
	}

	read(off: number, views: Uint8Array[]): MaybePromise<void> {
		this.#inside(off, sizeOf(views));
		const end = off + sizeOf(views), first = Math.floor(off / BLOCK), last = Math.ceil(end / BLOCK), need: [number, number][] = [];
		for (let c = this.#base.next(Math.floor(first / CLUSTER_BLOCKS)); c >= 0 && c * CLUSTER_BLOCKS < last; c = this.#base.next(c + 1)) {
			const m = this.baseBlocks(c) & maskOf(c, first, last);
			if (m) need.push([c, m]);
		}
		const top = this.top.read(off, views), wait = need.length ? this.#over(off, end, views, need, top) : top;
		if (!wait) return;
		const on: Promise<unknown> = wait.catch(() => {}).finally(() => this.#reading.delete(on));
		this.#reading.add(on);
		return wait;
	}

	/** Put the blocks of the base over what the top gave. */
	async #over(off: number, end: number, views: Uint8Array[], need: [number, number][], top: MaybePromise<void>): Promise<void> {
		await top;
		for (const [c, want] of need) await this.#load(c, (data, mask) => {
			for (let b = 0; b < CLUSTER_BLOCKS; b++) {
				if (!(want >> b & 1)) continue;
				const at = c * CLUSTER + b * BLOCK, lo = Math.max(off, at), hi = Math.min(end, at + BLOCK), from = popcount(mask & (1 << b) - 1) * BLOCK - at;
				// Not in the new base: the block became empty.
				copyIn(views, lo - off, mask >> b & 1 ? data.subarray(from + lo, from + hi) : new Uint8Array(hi - lo));
			}
		});
	}

	write(off: number, views: Uint8Array[]): MaybePromise<void> {
		const len = sizeOf(views);
		this.#inside(off, len);
		if (off % BLOCK || len % BLOCK) return this.#unaligned(off, len, views);
		return this.#change(off / BLOCK, (off + len) / BLOCK, () => this.top.write(off, views));
	}

	/** It reads, and then it writes complete blocks. */
	#unaligned(off: number, len: number, views: Uint8Array[]): MaybePromise<void> {
		const lo = Math.floor(off / BLOCK) * BLOCK, hi = Math.ceil((off + len) / BLOCK) * BLOCK, data = new Uint8Array(hi - lo);
		return this.#inOrder(lo / BLOCK, hi / BLOCK, async () => {
			await this.read(lo, [data]);
			let at = off - lo;
			for (const v of views) {
				data.set(v, at);
				at += v.length;
			}
			await this.#changeNow(lo / BLOCK, hi / BLOCK, () => this.top.write(lo, [data]));
		});
	}

	/** Start a change after the first write of the header, and after each change of the same blocks before it. */
	#inOrder(first: number, end: number, run: () => MaybePromise<void>): MaybePromise<void> {
		const before = [...this.#pending].filter((x) => x.first < end && first < x.end).map((x) => x.done.catch(() => {}));
		if (this.#first) before.push(this.#first);
		const wait = before.length ? Promise.all(before).then(run) : run();
		if (!wait) return;
		const me = { first, end, done: wait };
		const remove = () => { this.#pending.delete(me); };
		wait.then(remove, remove);
		this.#pending.add(me);
		return wait;
	}

	discard(off: number, len: number): MaybePromise<void> {
		this.#inside(off, len);
		const first = Math.ceil(off / BLOCK), end = Math.floor((off + len) / BLOCK);
		// Without data in the top this can still hide blocks of the base. So it is always a change, with a new generation after a seal.
		if (end > first) return this.#change(first, end, () => this.top.discard(off, len, true));
	}

	writeZeroes(off: number, len: number): MaybePromise<void> {
		if (off % BLOCK || len % BLOCK) return this.write(off, [new Uint8Array(len)]);
		return this.discard(off, len);
	}

	#change(first: number, end: number, run: () => MaybePromise<void>): MaybePromise<void> {
		return this.#inOrder(first, end, () => this.#changeNow(first, end, run));
	}

	/** Change the top, and then set the bits of the blocks. */
	#changeNow(first: number, end: number, run: () => MaybePromise<void>): MaybePromise<void> {
		this.#since?.range(first, end);
		const done = () => {
			if (this.#all) return this.#cut.range(first, end);
			for (let c = this.#base.next(Math.floor(first / CLUSTER_BLOCKS)); c >= 0 && c * CLUSTER_BLOCKS < end; c = this.#base.next(c + 1)) {
				this.#cut.set(c, maskOf(c, first, end) & this.#base.mask(c));
			}
		}, wait = run();
		if (!wait) return done();
		const on = { first, end };
		this.#running.add(on);
		return wait.then(done).finally(() => this.#running.delete(on));
	}

	/** Give the new bits to the top. The result is null if nothing has to wait. */
	#writeBits(): Promise<unknown> | null {
		for (const p of [...this.#cut.dirty]) {
			this.#cut.dirty.delete(p);
			const wait = this.top.write(BITS + p * BLOCK, [this.#cut.page(p)]);
			if (!wait) continue;
			const busy: Promise<unknown> = wait.finally(() => this.#busy.delete(busy));
			busy.catch(() => {});
			this.#busy.add(busy);
		}
		return this.#busy.size ? Promise.all(this.#busy) : null;
	}

	flush(): MaybePromise<void> {
		if (this.#pending.size || this.#first) {
			const writes = Array.from(this.#pending, change => change.done);
			if (this.#first) writes.push(this.#first);
			return Promise.all(writes).then(() => this.#flushBits());
		}
		return this.#flushBits();
	}

	#flushBits(): MaybePromise<void> {
		const wait = this.#writeBits();
		return wait ? wait.then(() => this.top.flush()) : this.top.flush();
	}

	/** For a machine snapshot. The guest stands still until `done`. */
	sealLater(): { point: Point; done: Promise<void> } {
		// New bits come only after a change of the top, so it has a new generation already, and the bits do not change it.
		const wait = this.#writeBits();
		if (!wait) return this.top.sealLater();
		return { point: this.point, done: wait.then(() => this.top.sealLater().done) };
	}

	// --- a save ------------------------------------------------------------------------

	/** The complete content, of the base and of the top. */
	moment(): Promise<Moment> {
		return this.#moment(false);
	}

	async #moment(track: boolean): Promise<Moment> {
		let cut!: Bits, base!: Base, size = 0;
		const f = await fix(this.top, () => {
			cut = this.#cut.copy();
			base = this.#base;
			size = this.size;
			if (!track) return;
			this.#since = new Bits();
			this.#all = true;
			// A part of them can come after this moment.
			for (const { first, end } of this.#running) this.#since.range(first, end);
		}), far = FAR / CLUSTER;
		/** Each cluster with data: the blocks that come from the base, and the parts in the top. */
		function* clusters() {
			let b = base.next(0);
			const old = (c: number) => base.mask(c) & ~cut.get(c);
			for (const { c, parts } of f.parts()) {
				if (c >= far) break;
				for (; b >= 0 && b < c; b = base.next(b + 1)) if (old(b)) yield { c: b, old: old(b), top: 0, parts: [] };
				if (b === c) b = base.next(b + 1);
				yield { c, old: old(c), top: parts.reduce((m, p) => m | p.mask, 0) & ~old(c), parts };
			}
			for (; b >= 0; b = base.next(b + 1)) if (old(b)) yield { c: b, old: old(b), top: 0, parts: [] };
		}
		let blocks = 0;
		for (const x of clusters()) blocks += popcount(x.old | x.top);
		const self = this, one = new Uint8Array(CLUSTER), data = new Uint8Array(CLUSTER);
		/** Put blocks of a cluster in their place among those of `mask`. */
		const take = (mask: number, want: number, from: Uint8Array, has: number) => {
			for (let b = 0; b < CLUSTER_BLOCKS; b++) if (want >> b & 1) {
				const at = popcount(has & (1 << b) - 1) * BLOCK;
				data.set(from.subarray(at, at + BLOCK), popcount(mask & (1 << b) - 1) * BLOCK);
			}
		};
		return {
			point: f.point, size, identity: f.identity, blocks, end: f.end,
			async *clusters() {
				for (const x of clusters()) {
					const mask = x.old | x.top;
					if (!mask) continue;
					if (x.top) take(mask, x.top, one, await f.read(x.c, x.parts, one));
					if (x.old) await self.#load(x.c, (b, has) => take(mask, x.old, b, has), base);
					yield { c: x.c, mask, data: data.subarray(0, popcount(mask) * BLOCK) };
				}
			},
		};
	}

	/**
	 * Save the content as a new base, and go on with it. The top then has only
	 * the changes after the save. `write` makes the file from the source, but
	 * does not yet put it in the place of the old one; it gives the id of the
	 * new base, and `place` for the step that replaces the file. A crash at
	 * any time leaves one of the two files, and the top is right for both.
	 * After an error of `place`, open the file that is there and call
	 * attach(): before that, a next save is refused.
	 */
	async replaceBase(write: (s: Source) => Promise<{ id: string; place: () => Promise<Base> }>): Promise<void> {
		if (this.#saving) throw new Error(`${this.name}: a save is on its way`);
		if (this.#unsure) throw new Error(`${this.name}: the last save stopped at its end: attach the file that is there`);
		this.#saving = true;
		try {
			await this.#first;
			const { id, place } = await write({ moment: () => this.#moment(true) });
			// The bits have each change since the moment, so they are right for both files.
			await this.flush();
			// After a save with an error, the header can name two files. The one that this save has read is there.
			await this.#setHead({ base: this.#base.id, next: id });
			this.#shut();
			this.#unsure = true;
			const base = await place();
			if (base.id !== id) throw new OtherBaseError(`${this.name}: the new file is ${base.id}, not ${id}`);
			this.#base = base;
			this.#unsure = false;
			await this.#setHead({ base: id, next: null });
			this.#all = false;
			this.#open();
			await this.#drop();
		} finally {
			// After an error, one of the two files is the base. As long as the header names both, the bits must be right for both.
			this.#all = this.#head.next !== null;
			this.#open();
			this.#since = null;
			this.#saving = false;
		}
	}

	/** Remove what the top has and the base has too: all that did not change since the save. */
	async #drop(): Promise<void> {
		const since = this.#since!, { map } = this.top.store, far = FAR / CLUSTER;
		for (const c of [...this.#cut.clusters()]) this.#cut.keep(c, since.get(c));
		// The bits first: without a bit, nobody looks at the data.
		await this.flush();
		// A read that began before the bits changed can still look for its data in the top.
		await Promise.all(this.#reading);
		for (let c = map.next(0); c >= 0 && c < far; c = map.next(c + 1)) {
			// `since` has a write from its start, so this never meets one that is on its way.
			for (let b = 0, gone = ~since.get(c) & 0xffff; b < CLUSTER_BLOCKS; b++) {
				if (!(gone >> b & 1)) continue;
				let e = b;
				while (gone >> e & 1) e++;
				await this.top.discard(c * CLUSTER + b * BLOCK, (e - b) * BLOCK);
				gone = ~since.get(c) & 0xffff;
				b = e;
			}
		}
	}

	// --- the rest is work of the top ------------------------------------------------------

	info(): DiskInfo {
		return { ...this.top.info(), size: this.size };
	}
	retry(): void {
		this.top.retry();
	}
	maintain(idle: boolean, pause?: () => Promise<void>): Promise<boolean> {
		return this.top.maintain(idle, pause);
	}

	async stop(): Promise<void> {
		if (!this.#closed && !this.top.failed) await this.flush();
		this.#end();
		await this.top.stop();
	}

	close(): void {
		if (!this.#closed && !this.top.failed) try {
			this.#writeBits()?.catch(() => {});
		} catch {
			// The disk has reported it.
		}
		this.#end();
		this.top.close();
	}

	#end(): void {
		this.#closed = true;
		this.#open();
	}
}
