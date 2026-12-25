// SPDX-License-Identifier: 0BSD
// A read-only disk image that comes from the network and is kept in the
// origin's file system (chunkstore.ts), not in RAM. The SDK's HttpBase keeps
// each chunk in RAM for ever; this class keeps at most `ramBytes`, and only
// for a short time.
//
// The image is its SHA-256 and its size. Where the bytes come from is the
// business of the source, and another address changes nothing here. The
// publisher gives a hash for each chunk, so wrong bytes of a server never
// reach the guest.
//
// A read of a chunk that is on disk and was checked goes from the file
// straight into the guest's memory. Only the guest's page cache keeps it.

import { ChunkStore, CHUNK, type ImageId } from "./chunkstore.ts";
import { CodedError } from "./codes.ts";
import type { Codec } from "./codec.ts";
import type { FileDir } from "./files.ts";
import { BodyReader, CHUNK_HASH, chunkIsRight, untilClosed, type ImageSource } from "./image-source.ts";
import { RamCache } from "./ramcache.ts";

export { CHUNK_HASH, chunkIsRight, httpSource, type ImageSource } from "./image-source.ts";

/** A read-only source of blocks. The snapshot rule uses `identity`. */
export interface BlockBase {
	readonly size: number;
	readonly identity: string;
	/** Fill `views` from byte `off`, at once or later. */
	read(off: number, views: Uint8Array[]): void | Promise<void>;
}

export interface ImageOptions {
	id: ImageId;
	/** For each chunk the first 16 bytes of its SHA-256. Without it only the hashes of the store are compared. */
	hashes?: Uint8Array | null;
	source: ImageSource;
	dir: FileDir;
	codec: Codec;
	/** The limit of the RAM cache in bytes. Default 16 MiB. */
	ramBytes?: number;
	/** The largest range that one request asks for. Default 4 MiB. */
	maxRequest?: number;
	/** Give the RAM cache back after this time without a read. Default 5 s. */
	idleMs?: number;
	/** A request that brings no byte for this time ends, and the chunks are asked for again. Default 60 s. */
	waitMs?: number;
	log?: (msg: string) => void;
}

/** Requests at the same time. More of them only fill the memory, on a slow line and on a fast one. */
const MOST_REQUESTS = 6;

/** The name of a publisher's list, for ChunkStore.open. */
export const listName = (codec: Codec, hashes: Uint8Array): string => codec.hash(hashes).toString(16);

export interface ImageStats {
	/** Requests to the server, and the bytes of the image that they brought. */
	requests: number;
	netBytes: number;
	/** Bytes that reads took from RAM and from the file. */
	ramHits: number;
	diskBytes: number;
	/** Chunks on disk, chunks in the image, and chunks that failed their hash. */
	chunks: number;
	total: number;
	/** Chunks that no place gave at the last try. They are asked for again. */
	failed: number;
	/** 1: the drive did not take the last chunk. What is missing then came from the site, and it is only in RAM. */
	noRoom: number;
	/** The guest waits for the network, and nothing arrived for this time (ms). 0: it does not wait. */
	stuckMs: number;
	/** Worker clock at the last guest read that had to wait. Background requests do not change it. */
	lastMiss: number;
	bad: number;
	/** Chunks that came with wrong bytes. */
	refused: number;
	/** RAM that the cache holds now. */
	ramBytes: number;
	storeBytes: number;
}

/** Pauses between two tries of a read, in ms: from the first one to the longest one. */
const PAUSE = 250, LONGEST = 15_000;

/** A read of the guest that waits for the network. */
interface Waiting {
	off: number;
	views: Uint8Array[];
	missing: Set<number>;
	wake?: () => void;
	/** performance.now() when it began to wait, or got its last chunk. */
	since: number;
}

export class CachedImage implements BlockBase {
	readonly store: ChunkStore;
	readonly ram: RamCache;
	readonly codec: Codec;
	#source: ImageSource;
	#hashes: Uint8Array | null;
	#log: (msg: string) => void;
	#max: number;
	#idleMs: number;
	/** 0: the source has limits of its own. */
	#waitMs: number;
	/** Chunks of a piece, if the source gives only whole pieces. */
	#unit: number;
	/** Chunk -> its fetch in flight. The promise does not reject. */
	#pending = new Map<number, Promise<void>>();
	#error: unknown;
	/** The reads of the guest that wait for the network now. */
	#waiting = new Set<Waiting>();
	/** Ends each pause between two tries. */
	#awake = new Set<() => void>();
	/** Chunks that no place gave at the last try (prefetch.ts). */
	failed = 0;
	/** How often somebody asked for a try at once. */
	retries = 0;
	/** Requests that run, and those that wait for a place: the ones of the guest first. */
	#running = 0;
	#queue: { c0: number; c1: number; go: () => void }[] = [];
	#end = new AbortController();
	#idle: ReturnType<typeof setTimeout> | undefined;
	/** Read-ahead: the chunk after the last window, and its size. */
	#aheadEnd = -1;
	#aheadWin = 0;
	#closed = false;
	#n = { requests: 0, netBytes: 0, ramHits: 0, diskBytes: 0, refused: 0 };
	/** Each read of the guest as [offset, length], when somebody asked for it: the build looks for what a start needs. */
	trace: [number, number][] | null = null;
	/** performance.now() of the last read that had to wait. */
	lastMiss = 0;

	private constructor(o: ImageOptions, store: ChunkStore) {
		this.store = store;
		this.codec = o.codec;
		this.ram = new RamCache(CHUNK, o.ramBytes ?? 16 * 1048576);
		// A request must fit in the cache with room for the readers.
		this.#max = Math.max(1, Math.min(Math.floor((o.maxRequest ?? 4 * 1048576) / CHUNK), Math.floor(this.ram.maxSlots / 2)));
		this.#idleMs = o.idleMs ?? 5000;
		this.#waitMs = o.source.ends ? 0 : o.waitMs ?? 60000;
		this.#source = o.source;
		this.#unit = (o.source.piece ?? 0) / CHUNK;
		this.#hashes = o.hashes ?? null;
		this.#log = o.log ?? (() => {});
	}

	/** Open the image. It needs no network: the store has this content, or it is emptied for it. */
	static async open(o: ImageOptions): Promise<CachedImage> {
		const piece = o.source.piece;
		if (piece !== undefined && (!Number.isSafeInteger(piece) || piece <= 0 || piece % CHUNK !== 0)) throw new CodedError("content-damaged", `pieces of ${piece} bytes`);
		if (o.hashes && o.hashes.length !== Math.ceil(o.id.size / CHUNK) * CHUNK_HASH) throw new CodedError("content-damaged", "the list of hashes does not fit the image");
		const store = await ChunkStore.open(o.dir, o.codec, { id: o.id, by: o.hashes ? listName(o.codec, o.hashes) : "" });
		try {
			return new CachedImage(o, store);
		} catch (e) {
			store.close();
			throw e;
		}
	}

	get size(): number {
		return this.store.id!.size;
	}

	get identity(): string {
		const { sha256, size } = this.store.id!;
		return `image sha256=${sha256} size=${size}`;
	}

	/** The guest cannot go on, and cannot be saved, while a read of it waits. */
	get waiting(): number {
		return this.#waiting.size;
	}

	/** For how long a read of the guest waits, and gets nothing. What arrives for others does not count. */
	get stuckMs(): number {
		return this.#waiting.size ? performance.now() - Math.min(...Array.from(this.#waiting, (w) => w.since)) : 0;
	}

	/** The user wants a try now. The time without an answer counts anew. */
	retry(): void {
		this.retries++;
		this.store.retry();
		for (const w of this.#waiting) w.since = performance.now();
		for (const f of [...this.#awake]) f();
	}

	/** A pause. True: retry() or close() ended it early. */
	pause(ms: number, signal?: AbortSignal): Promise<boolean> {
		return this.#pause(ms, undefined, signal);
	}

	#pause(ms: number, reader?: Waiting, signal?: AbortSignal): Promise<boolean> {
		return new Promise((r) => {
			const end = (early: boolean) => {
				clearTimeout(t);
				this.#awake.delete(wake);
				signal?.removeEventListener("abort", wake);
				if (reader) delete reader.wake;
				r(early);
			}, wake = () => end(true), t = setTimeout(end, ms, false);
			this.#awake.add(wake);
			if (reader) reader.wake = wake;
			signal?.addEventListener("abort", wake);
			if (this.#closed || signal?.aborted) wake();
		});
	}

	get closed(): boolean {
		return this.#closed;
	}

	stats(): ImageStats {
		return { ...this.#n, failed: this.failed, noRoom: Number(this.store.noRoom), stuckMs: this.stuckMs, lastMiss: this.lastMiss, chunks: this.store.count, total: this.store.chunks, bad: this.store.bad, ramBytes: this.ram.bytes, storeBytes: this.store.bytes };
	}

	read(off: number, views: Uint8Array[]): void | Promise<void> {
		const len = views.reduce((n, v) => n + v.length, 0);
		if (this.#closed) return Promise.reject(new CodedError("state", "the image is closed"));
		if (!Number.isSafeInteger(off) || off < 0 || len > this.size - off) return Promise.reject(new CodedError("state", `the image has no bytes ${off} to ${off + len}`));
		if (!len) return;
		this.trace?.push([off, len]);
		this.#used();
		const missing: number[] = [];
		// Each chunk goes to the guest at once: the next one can take its place in the RAM cache.
		for (let c = Math.floor(off / CHUNK); c * CHUNK < off + len; c++) if (!this.#copy(c, off, views)) missing.push(c);
		if (!missing.length) return;
		this.lastMiss = this.#lastRead;
		return this.#readLater(off, views, missing);
	}

	#lastRead = 0;

	#used(): void {
		this.#lastRead = performance.now();
		if (this.#idle === undefined) this.#idle = setTimeout(() => this.#onIdle(), this.#idleMs);
	}

	/** Copy the part of a read that is in chunk `c`. False: the chunk is not here, or nobody has compared it yet. */
	#copy(c: number, off: number, views: Uint8Array[]): boolean {
		const pending = this.#pending.has(c);
		let slot = pending ? undefined : this.ram.get(c);
		if (!slot && !(this.store.writes && this.store.ready(c))) {
			// Another writer can replace a slot. Copy from the same buffer that passed the check.
			if (!(this.store.ready(c) || this.store.trusted) || !this.store.load(c) || !this.store.ready(c)) return false;
			slot = this.codec.raw;
			if (!pending) this.ram.put(c)?.set(slot);
		}
		return this.#give(c, off, views, slot);
	}

	/** Copy the part of a read that is in chunk `c`, from `slot` or from the file. */
	#give(c: number, off: number, views: Uint8Array[], slot?: Uint8Array): boolean {
		const from = c * CHUNK, to = from + CHUNK;
		for (const v of views) {
			const a = Math.max(off, from), b = Math.min(off + v.length, to);
			if (a < b) {
				const part = v.subarray(a - off, b - off);
				if (slot) part.set(slot.subarray(a - from, b - from));
				else if (!this.store.read(c, a - from, part)) return false;
				this.#n[slot ? "ramHits" : "diskBytes"] += b - a;
			}
			off += v.length;
		}
		return true;
	}

	/**
	 * Wait for chunks from the network. This does not end before they are here:
	 * an error would stay in the guest for ever, as a file that is damaged. The
	 * page sees `stuckMs`, and tells the user.
	 */
	async #readLater(off: number, views: Uint8Array[], list: number[]): Promise<void> {
		const missing = new Set(list), me: Waiting = { off, views, missing, since: performance.now() };
		this.#waiting.add(me);
		try {
			for (let wait = PAUSE; ;) {
				const before = missing.size;
				for (const c of [...missing]) if (await this.recheck(c) && this.#copy(c, off, views)) missing.delete(c);
				if (this.#closed) throw new CodedError("state", "the image is closed");
				if (!missing.size) return;
				this.#error = undefined;
				this.#request(Math.min(...missing), Math.max(...missing));
				// A chunk that arrives goes into `views` at once (#run): in a small RAM cache the next one takes its place.
				if (this.store.writes) await this.#inTime(Promise.all([...missing].map((c) => this.#pending.get(c))), 0);
				else await this.#pause(1000, me);
				if (this.#closed) throw new CodedError("state", "the image is closed");
				for (const c of [...missing]) if (this.#copy(c, off, views)) missing.delete(c);
				if (!missing.size) return;
				wait = missing.size < before ? PAUSE : Math.min(LONGEST, wait * 2);
				if (this.#error) await this.pause(wait);
			}
		} finally {
			this.#waiting.delete(me);
		}
	}

	/**
	 * A chunk of a store that was filled without the publisher's list: compare
	 * it now. False: chunk `c` is not here. True: it is right.
	 */
	async recheck(c: number): Promise<boolean> {
		if (this.store.detached) await this.#inTime(this.store.claim(), 0);
		if (this.#closed || !this.store.has(c) && !this.store.refresh(c)) return false;
		if (this.store.ready(c)) return true;
		if (!this.store.load(c)) return false;
		if (this.store.ready(c)) return true;
		const head = this.store.id;
		const right = await this.#inTime(chunkIsRight(this.#hashes!, c, this.codec.raw.slice(0, this.store.length(c))), 0);
		// Taking over the store reloads its index while the digest can still be running.
		if (this.#closed || this.store.id !== head) return false;
		if (right) this.store.confirm(c);
		else this.store.forget(c);
		return right;
	}

	/** Whether chunk `c` needs a request. */
	#wanted(c: number): boolean {
		return !this.store.has(c) && !this.#pending.has(c) && !this.ram.get(c);
	}

	/** Fetch what is missing in [c0, c1], and the chunks after it for a sequential reader. */
	#request(c0: number, c1: number): void {
		let first = -1;
		for (let c = c0; c <= c1; c++) if (this.#wanted(c)) { first = c; break; }
		if (first < 0) return this.#hurry(c0, c1);
		const before = first > 0 && !this.#wanted(first - 1);
		this.#aheadWin = Math.min(this.#max, first === this.#aheadEnd ? Math.max(4, this.#aheadWin * 2) : before ? 4 : 0);
		const end = Math.min(this.store.chunks, c1 + 1 + this.#aheadWin);
		this.fetchRange(first, end);
		this.#hurry(c0, c1);
		this.#aheadEnd = end;
	}

	/**
	 * Fetch the chunks of [c0, end) that are not here, in requests of at most
	 * maxRequest bytes, or in whole pieces. One chunk is never fetched twice at
	 * a time. The promise resolves when they are here or failed.
	 */
	fetchRange(c0: number, end: number, priority: "auto" | "low" = "auto"): Promise<unknown> {
		const all: Promise<void>[] = [];
		if (this.#closed) return Promise.resolve();
		for (let c = c0; c < end;) {
			if (!this.#wanted(c)) {
				this.#keep(c++);
				continue;
			}
			if (this.#unit) {
				const first = c - c % this.#unit;
				c = Math.min(this.store.chunks, first + this.#unit);
				all.push(this.#run(first, c, priority));
				continue;
			}
			let e = c + 1;
			while (e < end && e - c < this.#max && this.#wanted(e)) e++;
			all.push(this.#run(c, e, priority));
			c = e;
		}
		return Promise.all(all);
	}

	/** Chunk `c` is only in RAM, because the drive was full. Perhaps there is room now. */
	#keep(c: number): void {
		if (this.store.has(c) || this.#pending.has(c) || !this.store.writes) return;
		const slot = this.ram.get(c);
		if (!slot) return;
		this.codec.raw.set(slot);
		this.store.store(c);
	}

	/** `p`, or an error when it takes longer than `ms` (0: no limit), or when the image is closed. */
	#inTime<T>(p: Promise<T>, ms = this.#waitMs): Promise<T> {
		return untilClosed(p, this.#end.signal, ms);
	}

	/** The guest waits for these chunks now. */
	#hurry(c0: number, c1: number): void {
		const now = this.#queue.filter((q) => q.c0 <= c1 && q.c1 > c0);
		if (now.length) this.#queue = [...now, ...this.#queue.filter((q) => !now.includes(q))];
	}

	/** Wait for a place among the requests. */
	async #turn(c0: number, c1: number): Promise<void> {
		if (this.#running >= MOST_REQUESTS) await new Promise<void>((go) => this.#queue.push({ c0, c1, go }));
		else this.#running++;
	}

	#done(): void {
		const next = this.#queue.shift();
		if (next) next.go();
		else this.#running--;
	}

	/** One request for the chunks [c0, c1). Each chunk is ready when its own bytes are in. */
	async #run(c0: number, c1: number, priority: "auto" | "low"): Promise<void> {
		const done = new Map<number, () => void>();
		// In a piece, some chunks can be here already.
		for (let c = c0; c < c1; c++) if (this.#wanted(c)) this.#pending.set(c, new Promise((r) => done.set(c, r)));
		const settle = (c: number) => {
			this.ram.unpin(c);
			if (!this.#closed && this.#idle === undefined) this.#used();
			this.#pending.delete(c);
			done.get(c)?.();
			done.delete(c);
			for (const w of this.#waiting) if (w.missing.has(c) || !w.missing.size) w.wake?.();
		};
		const start = c0 * CHUNK, stop = Math.min(this.size, c1 * CHUNK);
		let body: Promise<ReadableStream<Uint8Array>> | undefined, reader: BodyReader | undefined;
		const mine = new AbortController();
		// A chunk is put together in a slot of the cache, or here if all are in use.
		let c = c0, fill = 0, slot: Uint8Array | undefined;
		await this.#turn(c0, c1);
		try {
			if (this.#closed) throw new CodedError("state", "the image is closed");
			this.#used();
			this.#n.requests++;
			body = this.#source.read(start, stop, { priority, signal: AbortSignal.any([this.#end.signal, mine.signal]) });
			reader = new BodyReader(await this.#inTime(body));
			let pos = start;
			for (;;) {
				const value = await this.#inTime(reader.read());
				if (!value) break;
				if (pos + value.length > stop) throw new CodedError("content-damaged", "the answer is longer than the range");
				for (let o = 0; o < value.length;) {
					const k = Math.min(CHUNK - fill, value.length - o);
					if (done.has(c)) (slot ??= this.ram.put(c, true) ?? new Uint8Array(CHUNK)).set(value.subarray(o, o + k), fill);
					fill += k;
					o += k;
					if (fill < CHUNK && pos + o < stop) continue;
					if (!slot) {
						c++;
						fill = 0;
						continue;
					}
					// The bytes must be those of the publisher, before anybody uses them.
					if (this.#hashes && !(await chunkIsRight(this.#hashes, c, slot.subarray(0, fill)))) {
						this.#n.refused++;
						throw new CodedError("content-damaged", `chunk ${c} of the image has wrong bytes`);
					}
					if (this.#closed) throw new CodedError("state", "the image is closed");
					for (const w of this.#waiting) if (w.missing.delete(c)) {
						this.#give(c, w.off, w.views, slot);
						w.since = performance.now();
					}
					this.codec.raw.set(slot);
					// No room on disk: the RAM cache has the only copy.
					this.store.store(c);
					settle(c);
					c++;
					fill = 0;
					slot = undefined;
				}
				pos += value.length;
				this.#n.netBytes += value.length;
			}
			if (pos !== stop) throw new CodedError("content-offline", "the answer is shorter than the range");
		} catch (e) {
			mine.abort();
			if (reader) reader.cancel();
			// It can still come, and then nobody reads it.
			else void body?.then((b) => b.cancel()).catch(() => {});
			this.#error = e;
			if (!this.#closed) this.#log(`image: bytes ${start} to ${stop - 1}: ${(e as Error)?.message ?? e}`);
			// The chunk in work has only a part of its bytes.
			if (slot) this.ram.drop(c);
		} finally {
			for (const k of [...done.keys()]) settle(k);
			this.#done();
		}
	}

	get busy(): boolean {
		return this.#pending.size > 0;
	}

	/** No read for some time: make the store durable and give the RAM back. */
	#onIdle(): void {
		this.#idle = undefined;
		if (this.#closed) return;
		const left = this.#lastRead + this.#idleMs - performance.now();
		if (left > 0) this.#idle = setTimeout(() => this.#onIdle(), Math.ceil(left));
		// A pinned slot gets another idle timer when its request releases it.
		else if (this.ram.shrink()) void this.store.finish();
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#end.abort();
		this.retry();
		for (const q of this.#queue.splice(0)) q.go();
		clearTimeout(this.#idle);
		try {
			this.store.flush();
		} finally {
			this.store.close();
		}
	}
}
