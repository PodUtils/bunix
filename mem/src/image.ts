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
import { RamCache } from "./ramcache.ts";

/** A read-only source of blocks. The snapshot rule uses `identity`. */
export interface BlockBase {
	readonly size: number;
	readonly identity: string;
	/** Fill `views` from byte `off`, at once or later. */
	read(off: number, views: Uint8Array[]): void | Promise<void>;
}

/** Where the bytes of an image come from. */
export interface ImageSource {
	/** The host gives only whole pieces of this many bytes: each read is for one of them. */
	readonly piece?: number;
	/** The bytes [from, to), exactly. It rejects if they cannot come now. `signal`: nobody wants them any more. */
	read(from: number, to: number, o: { priority: "auto" | "low"; signal: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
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
	/** How long a read waits without any byte from the network before it fails. Default 60 s. */
	waitMs?: number;
	log?: (msg: string) => void;
}

/** Requests at the same time. More of them only fill the memory, on a slow line and on a fast one. */
const MOST_REQUESTS = 6;

/** Bytes of a hash that the publisher gives for a chunk. */
export const CHUNK_HASH = 16;

/** Whether `bytes` are chunk `c` of the publisher, who gave `hashes`. */
export async function chunkIsRight(hashes: Uint8Array, c: number, bytes: Uint8Array): Promise<boolean> {
	// The browser takes no view of a buffer that can grow (the RAM cache).
	const fixed = (bytes.buffer as ArrayBuffer).resizable ? bytes.slice() : bytes;
	const h = new Uint8Array(await crypto.subtle.digest("SHA-256", fixed as Uint8Array<ArrayBuffer>));
	for (let i = 0; i < CHUNK_HASH; i++) if (h[i] !== hashes[c * CHUNK_HASH + i]) return false;
	return true;
}

/** The name of a publisher's list, for ChunkStore.open. */
export const listName = (codec: Codec, hashes: Uint8Array): string => codec.hash(hashes).toString(16);

/** One file on a server that answers ranges. */
export function httpSource(url: string, doFetch: typeof fetch = (...a) => fetch(...a)): ImageSource {
	return {
		async read(from, to, { priority, signal }) {
			const r = await doFetch(url, { headers: { range: `bytes=${from}-${to - 1}` }, cache: "no-store", priority, signal } as RequestInit);
			const m = /^bytes (\d+)-(\d+)\/\d+$/i.exec(r.headers.get("content-range") ?? "");
			if (r.status === 206 && r.body && m && Number(m[1]) === from && Number(m[2]) === to - 1) return r.body;
			void r.body?.cancel().catch(() => {});
			throw new CodedError("content-missing", `${url}: HTTP ${r.status}`);
		},
	};
}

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
	bad: number;
	/** Chunks that came with wrong bytes. */
	refused: number;
	/** RAM that the cache holds now. */
	ramBytes: number;
	storeBytes: number;
}

/**
 * Reads the body of an answer into one buffer that it uses again and again.
 * The plain reader makes a new buffer for each piece, and a worker that runs
 * wasm collects them late: 215 MB of an image left 200 MB behind.
 */
class BodyReader {
	#own: ReadableStreamBYOBReader | null = null;
	#any: ReadableStreamDefaultReader<Uint8Array> | null = null;
	#buf = new Uint8Array(65536);

	constructor(body: ReadableStream<Uint8Array>) {
		try {
			this.#own = body.getReader({ mode: "byob" });
		} catch {
			// Not a stream of bytes.
			this.#any = body.getReader();
		}
	}

	/** The next bytes, good until the next call, or null at the end. */
	async read(): Promise<Uint8Array | null> {
		if (this.#any) return (await this.#any.read()).value ?? null;
		const { value, done } = await this.#own!.read(this.#buf);
		if (done || !value) return null;
		this.#buf = new Uint8Array(value.buffer as ArrayBuffer);
		return value;
	}

	cancel(): void {
		void (this.#own ?? this.#any)!.cancel().catch(() => {});
	}
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class CachedImage implements BlockBase {
	readonly store: ChunkStore;
	readonly ram: RamCache;
	readonly codec: Codec;
	#source: ImageSource;
	#hashes: Uint8Array | null;
	#log: (msg: string) => void;
	#max: number;
	#idleMs: number;
	#waitMs: number;
	/** Chunks of a piece, if the source gives only whole pieces. */
	#unit: number;
	/** Chunk -> its fetch in flight. The promise does not reject. */
	#pending = new Map<number, Promise<void>>();
	#error: unknown;
	/** performance.now() of the last byte from the network. Wrong bytes do not count. */
	#lastByte = 0;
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
		this.#waitMs = o.waitMs ?? 60000;
		this.#source = o.source;
		this.#unit = (o.source.piece ?? 0) / CHUNK;
		if (!Number.isInteger(this.#unit)) throw new CodedError("content-damaged", `pieces of ${o.source.piece} bytes`);
		this.#hashes = o.hashes ?? null;
		this.#log = o.log ?? (() => {});
	}

	/** Open the image. It needs no network: the store has this content, or it is emptied for it. */
	static async open(o: ImageOptions): Promise<CachedImage> {
		const store = await ChunkStore.open(o.dir, o.codec, { id: o.id, by: o.hashes ? listName(o.codec, o.hashes) : "" });
		try {
			if (o.hashes && o.hashes.length !== Math.ceil(o.id.size / CHUNK) * CHUNK_HASH) throw new CodedError("content-damaged", "the list of hashes does not fit the image");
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

	stats(): ImageStats {
		return { ...this.#n, chunks: this.store.count, total: this.store.chunks, bad: this.store.bad, ramBytes: this.ram.bytes, storeBytes: this.store.bytes };
	}

	read(off: number, views: Uint8Array[]): void | Promise<void> {
		const len = views.reduce((n, v) => n + v.length, 0);
		this.trace?.push([off, len]);
		if (this.#idle === undefined) this.#idle = setTimeout(() => this.#onIdle(), this.#idleMs);
		this.#lastRead = performance.now();
		const missing: number[] = [];
		// Each chunk goes to the guest at once: the next one can take its place in the RAM cache.
		for (let c = Math.floor(off / CHUNK); c * CHUNK < off + len; c++) if (!this.#copy(c, off, views)) missing.push(c);
		if (!missing.length) return;
		this.lastMiss = this.#lastRead;
		return this.#readLater(off, views, missing);
	}

	#lastRead = 0;

	/** Copy the part of a read that is in chunk `c`. False: the chunk is not here, or nobody has compared it yet. */
	#copy(c: number, off: number, views: Uint8Array[]): boolean {
		if (this.#pending.has(c)) return false;
		let slot: Uint8Array | undefined;
		if (!this.store.ready(c) && !(slot = this.ram.get(c))) {
			if (!this.store.trusted || !this.store.load(c)) return false;
			this.ram.put(c)?.set(this.codec.raw);
		}
		slot ??= this.ram.get(c);
		const from = c * CHUNK, to = from + CHUNK;
		for (const v of views) {
			const a = Math.max(off, from), b = Math.min(off + v.length, to);
			if (a < b) {
				const part = v.subarray(a - off, b - off);
				if (slot) part.set(slot.subarray(a - from, b - from));
				else this.store.read(c, a - from, part);
				this.#n[slot ? "ramHits" : "diskBytes"] += b - a;
			}
			off += v.length;
		}
		return true;
	}

	async #readLater(off: number, views: Uint8Array[], missing: number[]): Promise<void> {
		for (let end = performance.now() + this.#waitMs, wait = 250, tries = 1; ; tries++) {
			for (const c of missing) if (await this.recheck(c)) missing = missing.filter((x) => x !== c || !this.#copy(c, off, views));
			if (this.#closed) throw new CodedError("state", "the image is closed");
			if (!missing.length) return;
			this.#error = undefined;
			this.#request(missing[0]!, missing.at(-1)!);
			await Promise.all(missing.map((c) => this.#pending.get(c)));
			if (this.#closed) throw new CodedError("state", "the image is closed");
			missing = missing.filter((c) => !this.#copy(c, off, views));
			if (!missing.length) return;
			if (tries > 1 && performance.now() > Math.max(end, this.#lastByte + this.#waitMs)) throw this.#error ?? new CodedError("content-offline", `chunks ${missing} did not arrive`);
			if (this.#error) {
				await sleep(wait);
				wait = Math.min(5000, wait * 2);
			}
		}
	}

	/**
	 * A chunk of a store that was filled without the publisher's list: compare
	 * it now. False: chunk `c` is not here. True: it is right.
	 */
	async recheck(c: number): Promise<boolean> {
		if (!this.store.has(c)) return false;
		if (this.store.ready(c)) return true;
		if (!this.store.load(c)) return false;
		if (this.store.ready(c)) return true;
		const right = await chunkIsRight(this.#hashes!, c, this.codec.raw.slice(0, this.store.length(c)));
		if (this.#closed) return false;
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

	/** `p`, or an error when it takes longer than a read waits, or when the image is closed. */
	#inTime<T>(p: Promise<T>): Promise<T> {
		return new Promise((resolve, reject) => {
			const { signal } = this.#end, end = () => reject(new CodedError("state", "the image is closed"));
			const t = setTimeout(() => reject(new CodedError("content-offline", `no byte in ${this.#waitMs} ms`)), this.#waitMs);
			if (signal.aborted) end();
			signal.addEventListener("abort", end);
			void p.then(resolve, reject).finally(() => {
				clearTimeout(t);
				signal.removeEventListener("abort", end);
			});
		});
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
			this.#pending.delete(c);
			done.get(c)?.();
			done.delete(c);
		};
		const start = c0 * CHUNK, stop = Math.min(this.size, c1 * CHUNK);
		let body: Promise<ReadableStream<Uint8Array>> | undefined, reader: BodyReader | undefined;
		const mine = new AbortController();
		// A chunk is put together in a slot of the cache, or here if all are in use.
		let c = c0, fill = 0, slot: Uint8Array | undefined;
		await this.#turn(c0, c1);
		try {
			if (this.#closed) throw new CodedError("state", "the image is closed");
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
				this.#lastByte = performance.now();
			}
			if (pos !== stop) throw new CodedError("content-offline", "the answer is shorter than the range");
		} catch (e) {
			mine.abort();
			if (reader) reader.cancel();
			// It can still come, and then nobody reads it.
			else void body?.then((b) => b.cancel()).catch(() => {});
			this.#error = e;
			if (e instanceof CodedError && e.code === "content-damaged") this.#lastByte = 0;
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
		if (left > 0 || this.busy || !this.ram.shrink()) {
			this.#idle = setTimeout(() => this.#onIdle(), Math.max(200, left));
			return;
		}
		this.store.flush();
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#end.abort();
		for (const q of this.#queue.splice(0)) q.go();
		clearTimeout(this.#idle);
		try {
			this.store.flush();
		} finally {
			this.store.close();
		}
	}
}
