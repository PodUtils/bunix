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
import { newRefs } from "./map.ts";
import { fix, type Moment, type Source } from "./moment.ts";
import type { Base } from "./pack-file.ts";
import { LAYER, SLOT, encodeSlot, findSlot, mustKnow, type Slot } from "./slots.ts";
import type { Point } from "./super.ts";

/** Behind this byte the top has the header and the bits. The guest sees less than this. */
const FAR = 2 ** 40, BITS = FAR + CLUSTER, PAGES = FAR / (PAGE_CLUSTERS * CLUSTER);
const TOP = BITS + PAGES * BLOCK, MAGIC = "SEGLAYR\n";

interface Head extends Slot {
	/** The id of the base. */
	base: string;
	/** A save is on its way to put this base in the place of the other one. Both have the content that the top needs. */
	next: string | null;
	/** Bytes that the guest sees. */
	size: number;
}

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
	/** Changes and reads that wait for something. */
	#running = new Set<{ first: number; end: number; done: Promise<unknown> }>();
	#reading = new Set<Promise<unknown>>();
	/** A save of the content (a Moment), or one that replaces the base. Only one at a time: each needs the base as it is. */
	#saving = false;
	/** Writes of bits that are not complete. */
	#busy = new Set<Promise<unknown>>();
	/** The step that puts another base in place runs. */
	#replacing = false;
	/** Reads of the base wait for this. */
	#gate: { wait: Promise<void>; open: () => void } | null = null;
	#closed = false;
	/** The first write of the header, and the clean-up after a stop, are on their way. The changes of the guest come after it. */
	#first: Promise<void> | null = null;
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
			d.#first = (async () => {
				if (d.#head.next || d.size < size) await d.#setHead({ base: base.id, next: null, size: Math.max(d.size, size) });
				// A crash can leave data without a bit, and a stopped #drop() too. The base has the content of these blocks.
				await d.#empty((c) => d.#old(c));
			})().finally(() => { d.#first = null; });
			d.#first.catch(() => {});
			// On a full host the guest starts and reads, with the old size. Its changes wait, as always then.
			await Promise.race([d.#first, stalled]);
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

	/** The blocks of cluster c in the base, also after its file was away for some time. */
	async #load(c: number, use: (data: Uint8Array, mask: number) => void): Promise<void> {
		for (;;) {
			await this.#gate?.wait;
			if (this.#closed) throw new Error(`${this.name}: closed`);
			const base = this.#base, mask = base.mask(c);
			if (!mask) return use(new Uint8Array(0), 0);
			try {
				return await base.load(c, (data) => use(data, mask));
			} catch (e) {
				if (errorName(e) === "CorruptDiskError") throw e;
				// Another read found it first, or the file is already there again.
				if (!this.#closed && !this.#gate && base === this.#base) this.#lose(e as Error);
			}
		}
	}

	#lose(e: Error): void {
		this.#shut();
		this.#onLost(e);
	}

	/** The reads wait for the file. */
	get lost(): boolean {
		return this.#gate !== null;
	}

	/** The file is there again. Another file is an OtherBaseError, and the reads still wait. */
	async attach(base: Base): Promise<void> {
		const { base: old, next } = this.#head;
		if (this.#replacing) throw new Error(`${this.name}: a save is on its way`);
		// While the first header is on its way, it names the file that the disk was opened with.
		if (this.#first ? base.id !== this.#base.id : base.id !== old && base.id !== next) throw new OtherBaseError(`${this.name}: the file is ${base.id}, not ${old}`);
		this.#base = base;
		// A save stopped at the step that replaces the file. Now it is known which of the two is there.
		if (next && !this.#first) {
			await this.#setHead({ base: base.id, next: null });
			this.#all = false;
		}
		this.#open();
	}

	/** The blocks of cluster c that only the base has. */
	#old(c: number): number {
		return this.#base.mask(c) & ~this.#cut.get(c);
	}

	// --- requests of the guest ---------------------------------------------------------

	#inside(off: number, len: number): void {
		if (off < 0 || off + len > this.size) throw new RangeError(`${this.name}: bytes ${off} to ${off + len} are not on the disk`);
	}

	read(off: number, views: Uint8Array[]): MaybePromise<void> {
		const end = off + sizeOf(views), first = Math.floor(off / BLOCK), last = Math.ceil(end / BLOCK), need: [number, number][] = [];
		this.#inside(off, end - off);
		for (let c = this.#base.next(Math.floor(first / CLUSTER_BLOCKS)); c >= 0 && c * CLUSTER_BLOCKS < last; c = this.#base.next(c + 1)) {
			const m = this.#old(c) & maskOf(c, first, last);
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
			for (let b = 0; b < CLUSTER_BLOCKS;) {
				// One copy for blocks that are together. A block that is not in the base any more became empty.
				const has = mask >> b & 1, start = b;
				if (!(want >> b & 1)) {
					b++;
					continue;
				}
				while (want >> b & 1 && (mask >> b & 1) === has) b++;
				const at = c * CLUSTER + start * BLOCK, lo = Math.max(off, at), hi = Math.min(end, c * CLUSTER + b * BLOCK), from = popcount(mask & (1 << start) - 1) * BLOCK - at;
				copyIn(views, lo - off, has ? data.subarray(from + lo, from + hi) : new Uint8Array(hi - lo));
			}
		});
	}

	write(off: number, views: Uint8Array[]): MaybePromise<void> {
		const len = sizeOf(views);
		this.#inside(off, len);
		if (off % BLOCK || len % BLOCK) return this.#unaligned(off, len, views);
		return this.#change(off / BLOCK, (off + len) / BLOCK, () => this.top.write(off, views));
	}

	/** A write that is not in whole blocks: read them, change them, write them. No other change of these blocks comes between. */
	#unaligned(off: number, len: number, views: Uint8Array[]): MaybePromise<void> {
		const first = Math.floor(off / BLOCK), end = Math.ceil((off + len) / BLOCK);
		return this.#change(first, end, async () => {
			const data = new Uint8Array((end - first) * BLOCK);
			await this.read(first * BLOCK, [data]);
			let at = off - first * BLOCK;
			for (const v of views) {
				data.set(v, at);
				at += v.length;
			}
			await this.top.write(first * BLOCK, [data]);
		});
	}

	discard(off: number, len: number): MaybePromise<void> {
		const first = Math.ceil(off / BLOCK), end = Math.floor((off + len) / BLOCK);
		this.#inside(off, len);
		// Without data in the top this can still hide blocks of the base. So it is always a change, with a new generation after a seal.
		if (end > first) return this.#change(first, end, () => this.top.discard(off, len, true));
	}

	writeZeroes(off: number, len: number): MaybePromise<void> {
		if (off % BLOCK || len % BLOCK) return this.write(off, [new Uint8Array(len)]);
		return this.discard(off, len);
	}

	/** Change the top, and then set the bits of the blocks. Changes of the same blocks go one after the other. */
	#change(first: number, end: number, run: () => MaybePromise<void>): MaybePromise<void> {
		if (this.#first) return this.#first.then(() => this.#change(first, end, run));
		this.#since?.range(first, end);
		const done = () => {
			if (this.#all) return this.#cut.range(first, end);
			for (let c = this.#base.next(Math.floor(first / CLUSTER_BLOCKS)); c >= 0 && c * CLUSTER_BLOCKS < end; c = this.#base.next(c + 1)) {
				this.#cut.set(c, maskOf(c, first, end) & this.#base.mask(c));
			}
		}, before = [...this.#running].filter((x) => x.first < end && first < x.end).map((x) => x.done);
		const wait = before.length ? Promise.allSettled(before).then(run) : run();
		if (!wait) return done();
		const all = wait.then(done), on = { first, end, done: all };
		this.#running.add(on);
		return all.finally(() => this.#running.delete(on));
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
		if (this.#saving && !track) throw new Error(`${this.name}: a save is on its way`);
		this.#saving = true;
		try {
			return await this.#fixed(track);
		} catch (e) {
			this.#saving = track;
			throw e;
		}
	}

	async #fixed(track: boolean): Promise<Moment> {
		let cut!: Bits;
		const f = await fix(this.top, () => {
			cut = this.#cut.copy();
			if (!track) return;
			this.#since = new Bits();
			this.#all = true;
			// A part of them can come after this moment.
			for (const { first, end } of this.#running) this.#since.range(first, end);
		}), base = this.#base, { size } = this, far = FAR / CLUSTER;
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
			point: f.point, size, identity: this.top.super.identity, blocks,
			end: () => {
				f.end();
				// replaceBase() goes on until the new base is in place.
				if (!track) this.#saving = false;
			},
			async *clusters() {
				for (const x of clusters()) {
					const mask = x.old | x.top;
					if (!mask) continue;
					if (x.top) take(mask, x.top, one, await f.read(x.c, x.parts, one));
					if (x.old) await self.#load(x.c, (b, has) => take(mask, x.old, b, has));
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
	 * If `place` fails, nobody knows which file is there: the reads wait, and
	 * the owner calls attach() with the file that it finds.
	 */
	async replaceBase(write: (s: Source) => Promise<{ id: string; place: () => Promise<Base> }>): Promise<void> {
		if (this.#saving) throw new Error(`${this.name}: a save is on its way`);
		this.#saving = true;
		try {
			await this.#first;
			if (this.#head.next) throw new Error(`${this.name}: a save is on its way`);
			const { id, place } = await write({ moment: () => this.#moment(true) });
			if (!this.#since) throw new Error(`${this.name}: the save has not read the disk`);
			// The bits have each change since the moment, so they are right for both files.
			await this.flush();
			await this.#setHead({ next: id });
			this.#replacing = true;
			this.#shut();
			let base: Base;
			try {
				base = await place();
				if (base.id !== id) throw new OtherBaseError(`${this.name}: the new file is ${base.id}, not ${id}`);
			} catch (e) {
				// The bits stay right for both files until attach().
				this.#replacing = false;
				if (!this.#closed) this.#onLost(e as Error);
				throw e;
			}
			this.#base = base;
			await this.#setHead({ base: id, next: null });
			this.#all = this.#replacing = false;
			this.#open();
			await this.#drop(this.#since);
		} finally {
			if (!this.#head.next) this.#all = false;
			this.#since = null;
			this.#saving = false;
		}
	}

	/** Remove what the top has and the base has too: all that did not change since the save. */
	async #drop(since: Bits): Promise<void> {
		for (const c of [...this.#cut.clusters()]) this.#cut.keep(c, since.get(c));
		// The bits first: without a bit, nobody looks at the data.
		await this.flush();
		// A read that began before the bits changed can still look for its data in the top.
		await Promise.all(this.#reading);
		// `since` has a write from its start, so this never meets one that is on its way.
		await this.#empty((c) => ~since.get(c));
	}

	/** Give space of the top back: that of the blocks that `which` says at the moment of each step. */
	async #empty(which: (c: number) => number): Promise<void> {
		const { map } = this.top.store, far = FAR / CLUSTER, refs = newRefs(), has = (c: number) => refs.slice(0, map.lookup(c, refs)).reduce((m, r) => m | r.mask, 0);
		for (let c = map.next(0); c >= 0 && c < far; c = map.next(c + 1)) {
			for (let b = 0; b < CLUSTER_BLOCKS; b++) {
				const gone = which(c) & has(c);
				if (!(gone >> b & 1)) continue;
				let e = b;
				while (gone >> e & 1) e++;
				await this.top.discard(c * CLUSTER + b * BLOCK, (e - b) * BLOCK);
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

const sizeOf = (views: Uint8Array[]): number => views.reduce((n, v) => n + v.length, 0);

/** Copy `data` to byte `at` of the views. */
function copyIn(views: Uint8Array[], at: number, data: Uint8Array): void {
	for (const v of views) {
		if (!data.length) return;
		if (at >= v.length) {
			at -= v.length;
			continue;
		}
		const n = Math.min(v.length - at, data.length);
		v.set(data.subarray(0, n), at);
		data = data.subarray(n);
		at = 0;
	}
}

const encodeHead = (d: SegDisk, h: Head): Uint8Array => encodeSlot(d.codec, d.codec.buffers[2]!, MAGIC, h);

/** The header on the top. */
async function headOf(top: SegDisk): Promise<Head> {
	if (!(top.super.refuse & LAYER)) throw new CorruptDiskError(`${top.name}: this disk has no base`);
	const bytes = new Uint8Array(SLOT);
	await top.read(FAR, [bytes]);
	const found = findSlot<Head>(top.codec, top.codec.buffers[2]!, MAGIC, bytes);
	if (found.state === "unsupported") mustKnow(`the header of the changes of ${top.name}`, found.version, found.refuse);
	if (found.state !== "ok") throw new CorruptDiskError(`${top.name}: the header of the changes is damaged`);
	return found.slot;
}
