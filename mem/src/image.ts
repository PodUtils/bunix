// SPDX-License-Identifier: 0BSD
// A read-only disk image from HTTP that is kept in the origin's file system
// (chunkstore.ts) and not in RAM. The SDK's HttpBase keeps each chunk in RAM
// for ever; this class keeps at most `ramBytes`, and only for a short time.
//
// A read of a chunk that is on disk and was checked goes from the file
// straight into the guest's memory. Only the guest's page cache keeps it.

import { ChunkStore, CHUNK, type ImageId } from "./chunkstore.ts";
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

export interface ImageOptions {
	url: string;
	dir: FileDir;
	codec: Codec;
	/** The limit of the RAM cache in bytes. Default 16 MiB. */
	ramBytes?: number;
	/** The largest range that one request asks for. Default 4 MiB. */
	maxRequest?: number;
	/** Give the RAM cache back after this time without a read. Default 5 s. */
	idleMs?: number;
	/** How long a read waits for the network before it fails. Default 60 s. */
	waitMs?: number;
	fetch?: typeof fetch;
	log?: (msg: string) => void;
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
	readonly url: string;
	readonly store: ChunkStore;
	readonly ram: RamCache;
	readonly codec: Codec;
	/** The image on the server is another one than this one. */
	changed = false;
	#fetch: typeof fetch;
	#log: (msg: string) => void;
	#max: number;
	#idleMs: number;
	#waitMs: number;
	/** Chunk -> its fetch in flight. The promise does not reject. */
	#pending = new Map<number, Promise<void>>();
	#error: unknown;
	#idle: ReturnType<typeof setTimeout> | undefined;
	/** Read-ahead: the chunk after the last window, and its size. */
	#aheadEnd = -1;
	#aheadWin = 0;
	#closed = false;
	#n = { requests: 0, netBytes: 0, ramHits: 0, diskBytes: 0 };
	/** performance.now() of the last read that had to wait. */
	lastMiss = 0;

	private constructor(o: ImageOptions, store: ChunkStore) {
		this.url = o.url;
		this.store = store;
		this.codec = o.codec;
		this.ram = new RamCache(CHUNK, o.ramBytes ?? 16 * 1048576);
		// A request must fit in the cache with room for the readers.
		this.#max = Math.max(1, Math.min(Math.floor((o.maxRequest ?? 4 * 1048576) / CHUNK), Math.floor(this.ram.maxSlots / 2)));
		this.#idleMs = o.idleMs ?? 5000;
		this.#waitMs = o.waitMs ?? 60000;
		this.#fetch = o.fetch ?? fetch.bind(globalThis);
		this.#log = o.log ?? (() => {});
	}

	/**
	 * Open the image. A complete store needs no network. Else one small
	 * request asks the server for the size and the validator: another image
	 * empties the store, and no answer leaves it as it is (offline).
	 */
	static async open(o: ImageOptions): Promise<CachedImage> {
		const store = await ChunkStore.open(o.dir, o.codec);
		const im = new CachedImage(o, store);
		try {
			const same = store.id?.url === o.url;
			if (same && store.complete) return im;
			let now: ImageId | null = null;
			try {
				now = await im.#probe();
			} catch (e) {
				if (!same) throw e;
				im.#log(`image: the server did not answer (${(e as Error).message}); using the ${store.count} of ${store.chunks} chunks on disk`);
			}
			if (now && !(same && store.id!.size === now.size && store.id!.validator === now.validator)) store.reset(now);
			return im;
		} catch (e) {
			store.close();
			throw e;
		}
	}

	/** Ask the server for the size and the validator, with a range of one byte. */
	async #probe(): Promise<ImageId> {
		const r = await this.#fetch(this.url, { headers: { range: "bytes=0-0" }, cache: "no-store" });
		this.#n.requests++;
		const m = /^bytes 0-0\/(\d+)$/i.exec(r.headers.get("content-range") ?? "");
		void r.body?.cancel().catch(() => {});
		if (r.status !== 206 || !m) throw new Error(`${this.url}: HTTP ${r.status}, no range support`);
		return { url: this.url, size: Number(m[1]), validator: r.headers.get("etag") ?? r.headers.get("last-modified") ?? "" };
	}

	/** Ask the server if it still has this image. It sets `changed`; the machine goes on with the old one. */
	async revalidate(): Promise<boolean> {
		const id = this.store.id!, now = await this.#probe();
		this.changed = now.size !== id.size || now.validator !== id.validator;
		return !this.changed;
	}

	get size(): number {
		return this.store.id!.size;
	}

	get identity(): string {
		const { url, size, validator } = this.store.id!;
		return `image ${url} ${size} ${validator}`;
	}

	stats(): ImageStats {
		return { ...this.#n, chunks: this.store.count, total: this.store.chunks, bad: this.store.bad, ramBytes: this.ram.bytes, storeBytes: this.store.bytes };
	}

	read(off: number, views: Uint8Array[]): void | Promise<void> {
		const len = views.reduce((n, v) => n + v.length, 0);
		if (this.#idle === undefined) this.#idle = setTimeout(() => this.#onIdle(), this.#idleMs);
		this.#lastRead = performance.now();
		const c0 = Math.floor(off / CHUNK), c1 = Math.floor((off + len - 1) / CHUNK);
		const missing = this.#prepare(c0, c1);
		if (missing) {
			this.lastMiss = this.#lastRead;
			return this.#readLater(off, views, c0, c1);
		}
		this.#copy(off, views);
	}

	#lastRead = 0;

	/** Bring chunks from the file into a usable state. True if some must come from the network. */
	#prepare(c0: number, c1: number): boolean {
		let missing = false;
		for (let c = c0; c <= c1; c++) {
			if (this.store.ready(c) || this.ram.get(c) && !this.#pending.has(c)) continue;
			if (!this.#pending.has(c) && this.store.load(c)) {
				const slot = this.ram.put(c);
				slot?.set(this.codec.raw);
				continue;
			}
			missing = true;
		}
		return missing;
	}

	async #readLater(off: number, views: Uint8Array[], c0: number, c1: number): Promise<void> {
		for (const end = performance.now() + this.#waitMs, t = { wait: 250 }; ;) {
			this.#request(c0, c1);
			this.#error = undefined;
			const waits: Promise<void>[] = [];
			for (let c = c0; c <= c1; c++) {
				const p = this.#pending.get(c);
				if (p) waits.push(p);
			}
			await Promise.all(waits);
			if (this.#closed) throw new Error("the image is closed");
			if (!this.#prepare(c0, c1)) return this.#copy(off, views);
			if (this.changed || performance.now() > end) throw this.#error ?? new Error(`${this.url}: chunks ${c0} to ${c1} did not arrive`);
			if (this.#error) {
				await sleep(t.wait);
				t.wait = Math.min(5000, t.wait * 2);
			}
		}
	}

	#copy(off: number, views: Uint8Array[]): void {
		for (const v of views) {
			for (let p = 0; p < v.length;) {
				const c = Math.floor(off / CHUNK), at = off - c * CHUNK;
				const n = Math.min(v.length - p, CHUNK - at);
				const slot = this.ram.get(c);
				const to = n === v.length ? v : v.subarray(p, p + n);
				if (slot) {
					to.set(slot.subarray(at, at + n));
					this.#n.ramHits += n;
				} else {
					this.store.read(c, at, to);
					this.#n.diskBytes += n;
				}
				off += n;
				p += n;
			}
		}
	}

	/** Whether chunk `c` needs a request. */
	#wanted(c: number): boolean {
		return !this.store.has(c) && !this.#pending.has(c) && !this.ram.get(c);
	}

	/** Fetch what is missing in [c0, c1], and the chunks after it for a sequential reader. */
	#request(c0: number, c1: number): void {
		let first = -1;
		for (let c = c0; c <= c1; c++) if (this.#wanted(c)) { first = c; break; }
		if (first < 0) return;
		const before = first > 0 && !this.#wanted(first - 1);
		this.#aheadWin = Math.min(this.#max, first === this.#aheadEnd ? Math.max(4, this.#aheadWin * 2) : before ? 4 : 0);
		const end = Math.min(this.store.chunks, c1 + 1 + this.#aheadWin);
		this.fetchRange(first, end);
		this.#aheadEnd = end;
	}

	/**
	 * Fetch the chunks of [c0, end) that are not here, in requests of at most
	 * maxRequest bytes. One chunk is never fetched twice at a time. The
	 * promise resolves when they are here or failed.
	 */
	fetchRange(c0: number, end: number, priority: "auto" | "low" = "auto"): Promise<unknown> {
		const all: Promise<void>[] = [];
		for (let c = c0; c < end;) {
			if (!this.#wanted(c)) { c++; continue; }
			let e = c + 1;
			while (e < end && e - c < this.#max && this.#wanted(e)) e++;
			all.push(this.#run(c, e, priority));
			c = e;
		}
		return Promise.all(all);
	}

	/** One request for the chunks [c0, c1). Each chunk is ready when its own bytes are in. */
	async #run(c0: number, c1: number, priority: "auto" | "low"): Promise<void> {
		const done = new Map<number, () => void>();
		for (let c = c0; c < c1; c++) this.#pending.set(c, new Promise((r) => done.set(c, r)));
		const settle = (c: number) => {
			this.ram.unpin(c);
			this.#pending.delete(c);
			done.get(c)?.();
			done.delete(c);
		};
		const start = c0 * CHUNK, stop = Math.min(this.size, c1 * CHUNK);
		let reader: BodyReader | undefined;
		// A chunk is put together in a slot of the cache, or here if all are in use.
		let c = c0, fill = 0, slot: Uint8Array | undefined;
		try {
			this.#n.requests++;
			const r = await this.#fetch(this.url, { headers: { range: `bytes=${start}-${stop - 1}` }, cache: "no-store", priority } as RequestInit);
			this.#verify(r, start, stop);
			reader = new BodyReader(r.body!);
			let pos = start;
			for (;;) {
				const value = await reader.read();
				if (!value) break;
				if (this.#closed) throw new Error("the image is closed");
				if (pos + value.length > stop) throw new Error("the answer is longer than the range");
				for (let o = 0; o < value.length;) {
					slot ??= this.ram.put(c, true) ?? new Uint8Array(CHUNK);
					const k = Math.min(CHUNK - fill, value.length - o);
					slot.set(value.subarray(o, o + k), fill);
					fill += k;
					o += k;
					if (fill < CHUNK && pos + o < stop) continue;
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
			if (pos !== stop) throw new Error("the answer is shorter than the range");
		} catch (e) {
			reader?.cancel();
			this.#error = e;
			if (!this.#closed) this.#log(`image: bytes ${start} to ${stop - 1}: ${(e as Error)?.message ?? e}`);
			// The chunk in work has only a part of its bytes.
			if (slot) this.ram.drop(c);
		} finally {
			for (const k of [...done.keys()]) settle(k);
		}
	}

	/** An answer must be this range of the same image. */
	#verify(r: Response, start: number, stop: number): void {
		const id = this.store.id!, v = r.headers.get("etag") ?? r.headers.get("last-modified") ?? "";
		const m = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(r.headers.get("content-range") ?? "");
		if (r.status === 206 && m && r.body && Number(m[1]) === start && Number(m[2]) === stop - 1 && Number(m[3]) === id.size && (!id.validator || !v || v === id.validator)) return;
		void r.body?.cancel().catch(() => {});
		if (m && (Number(m[3]) !== id.size || v !== id.validator)) this.changed = true;
		throw new Error(`HTTP ${r.status}${this.changed ? ", and the image on the server changed" : ""}`);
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
		clearTimeout(this.#idle);
		this.store.flush();
		this.store.close();
	}
}
