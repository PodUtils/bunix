// SPDX-License-Identifier: 0BSD
// Reads a large part of a release, which the build cut in pieces. Each
// request is for one whole piece: many static hosts send the whole file when
// a page asks for a range of it (Cloudflare Workers does), so ranges save
// nothing there.

import { CHUNK } from "../../mem/src/chunkstore.ts";
import { CodedError } from "../../mem/src/codes.ts";
import { chunkIsRight } from "../../mem/src/image-source.ts";
import { base64Bytes, contentPath, pieceName, type Digest } from "./release.ts";

type Fetch = typeof fetch;
type Bytes = Uint8Array<ArrayBuffer>;

export interface Pieces {
	digest: Digest;
	bytes: number;
	piece?: number;
	chunks?: string;
}

/** Pieces that all() asks for at the same time: the way to a server is long for some users. */
const AHEAD = 4;
/** The longest time without a byte, before another place is asked. */
const SILENT_MS = 20_000;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The body of a piece from one place. Nobody has checked its bytes. */
interface Answer {
	place: string;
	body: ReadableStream<Bytes>;
}

export class PartsFile {
	readonly file: Pieces;
	readonly piece: number;
	readonly count: number;
	/** The places, the one that answered last first. */
	#places: string[];
	#fetch: Fetch;
	#hashes: Bytes | null;
	#silentMs: number;
	/** Called with the count of bytes that arrived and are right. */
	onBytes: (n: number) => void = () => {};

	/** `places`: addresses of directories with c/. */
	constructor(file: Pieces, places: readonly string[], doFetch: Fetch = (...a) => fetch(...a), silentMs = SILENT_MS) {
		this.file = file;
		this.piece = file.piece ?? file.bytes;
		this.count = Math.ceil(file.bytes / this.piece);
		this.#places = [...places];
		this.#fetch = doFetch;
		this.#hashes = file.chunks ? base64Bytes(file.chunks) : null;
		this.#silentMs = silentMs;
	}

	/** Ask one place for piece `i`. */
	async #ask(i: number, place: string, init: RequestInit): Promise<Answer> {
		const path = contentPath(this.file.digest, pieceName(i, this.piece));
		// No copy in the HTTP cache: what is of use later is in the store of the image.
		const r = await inTime(this.#fetch(new URL(path, place).href, { cache: "no-store", ...init }), this.#silentMs);
		// Some hosts give a page of text for a file that is not there.
		if (r.status === 200 && r.body && !/^text\/html/.test(r.headers.get("content-type") ?? "")) return { place, body: r.body };
		void r.body?.cancel().catch(() => {});
		throw new CodedError("content-missing", `${path}: HTTP ${r.status}`);
	}

	/**
	 * The chunks of piece `i` after the first `state.got` ones, each one good
	 * until the next step. A place with an error, too few bytes, wrong bytes or
	 * no bytes is left at once, and the next one goes on where it stopped. When
	 * no place has the rest, this throws.
	 */
	async *#chunks(i: number, state: { got: number }, init: RequestInit, first?: Promise<Answer>): AsyncGenerator<Bytes, void> {
		const at = i * this.piece / CHUNK, size = Math.min(this.piece, this.file.bytes - i * this.piece);
		let last: unknown;
		for (const place of [...this.#places]) {
			let from = place;
			try {
				const a = await (first ?? this.#ask(i, place, init));
				from = a.place;
				let n = 0;
				for await (const b of cut(a.body, size, this.#silentMs)) {
					if (n++ < state.got) continue;
					if (this.#hashes && !(await chunkIsRight(this.#hashes, at + state.got, b))) throw new CodedError("content-damaged", `piece ${i} of ${this.file.digest}`);
					state.got++;
					this.onBytes(b.length);
					yield b;
				}
				if (this.#places[0] !== from) this.#places = [from, ...this.#places.filter((p) => p !== from)];
				return;
			} catch (e) {
				if (init.signal?.aborted) throw e;
				last = e;
				// This place is the last one from now on.
				this.#places = [...this.#places.filter((p) => p !== from), from];
			}
			first = undefined;
		}
		throw last;
	}

	/** The bytes [from, to), which are whole pieces, for the image cache. The stream uses one buffer again and again. */
	async pieces(from: number, to: number, init: RequestInit = {}): Promise<ReadableStream<Bytes>> {
		const i = from / this.piece;
		if (!Number.isInteger(i) || to !== Math.min(from + this.piece, this.file.bytes)) throw new CodedError("state", `bytes ${from} to ${to} are not a piece`);
		const stop = new AbortController(), signal = init.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal, chunks = this.#chunks(i, { got: 0 }, { ...init, signal });
		let left: Bytes = new Uint8Array(0);
		return new ReadableStream({
			type: "bytes",
			async pull(ctl) {
				if (!left.length) {
					const { value, done } = await chunks.next();
					if (done) {
						ctl.close();
						return void ctl.byobRequest?.respond(0);
					}
					left = value;
				}
				const to = ctl.byobRequest?.view, n = to ? Math.min(to.byteLength, left.length) : left.length;
				if (to) {
					new Uint8Array(to.buffer, to.byteOffset, n).set(left.subarray(0, n));
					ctl.byobRequest!.respond(n);
				} else ctl.enqueue(left.slice());
				left = left.subarray(n);
			},
			cancel: () => stop.abort(),
		}) as ReadableStream<Bytes>;
	}

	/**
	 * The whole file. When no place has a piece, all are asked again after a
	 * pause that grows; for a file that does not even start, one time.
	 */
	all(tries = 5): ReadableStream<Bytes> {
		const stop = new AbortController(), chunks = this.#all(tries, stop.signal);
		return new ReadableStream({
			async pull(ctl) {
				const { value, done } = await chunks.next();
				if (done) ctl.close();
				else ctl.enqueue(value.slice());
			},
			cancel: () => stop.abort(),
		});
	}

	async *#all(tries: number, signal: AbortSignal): AsyncGenerator<Bytes, void> {
		const asked = new Map<number, Promise<Answer>>(), init: RequestInit = { signal };
		for (let i = 0; i < this.count; i++) {
			const state = { got: 0 };
			for (let failed = 0; ;) {
				for (let k = i; k < Math.min(this.count, i + AHEAD); k++) if (!asked.has(k)) {
					const p = this.#ask(k, this.#places[0]!, init);
					p.catch(() => {});
					asked.set(k, p);
				}
				const before = state.got, first = asked.get(i);
				asked.set(i, new Promise(() => {}));
				try {
					yield* this.#chunks(i, state, init, first);
					asked.delete(i);
					break;
				} catch (e) {
					if (state.got > before) failed = 0;
					if (signal.aborted || ++failed > (i || state.got ? tries : 1)) throw e;
					asked.delete(i);
					await wait(200 * 2 ** failed);
				}
			}
		}
	}
}

async function inTime<T>(p: Promise<T>, ms: number): Promise<T> {
	let late: ReturnType<typeof setTimeout>;
	const silent = new Promise<never>((_, no) => { late = setTimeout(() => no(new CodedError("content-offline", `no byte in ${ms} ms`)), ms); });
	return Promise.race([p, silent]).finally(() => clearTimeout(late));
}

/**
 * A stream of exactly `size` bytes, in chunks of CHUNK bytes (the last one can
 * be shorter). All of them are in one buffer: a worker that runs wasm collects
 * old buffers late, and an image left 200 MB of them behind.
 */
async function* cut(s: ReadableStream<Bytes>, size: number, silentMs: number): AsyncGenerator<Bytes, void> {
	let own: ReadableStreamBYOBReader | null = null, any: ReadableStreamDefaultReader<Bytes> | null = null;
	try {
		own = s.getReader({ mode: "byob" });
	} catch {
		// Not a stream of bytes.
		any = s.getReader();
	}
	const chunk = new Uint8Array(Math.min(CHUNK, size));
	let buf = new Uint8Array(65536), fill = 0, at = 0;
	try {
		for (;;) {
			const { value, done } = await inTime<ReadableStreamReadResult<Bytes>>(own ? own.read(buf) as Promise<ReadableStreamReadResult<Bytes>> : any!.read(), silentMs);
			if (done) break;
			if (at + value.length > size) throw new CodedError("content-damaged", "a piece is longer than it must be");
			at += value.length;
			for (let o = 0; o < value.length;) {
				const n = Math.min(chunk.length - fill, value.length - o);
				chunk.set(value.subarray(o, o + n), fill);
				o += n;
				fill += n;
				if (fill < chunk.length && at - value.length + o < size) continue;
				yield chunk.subarray(0, fill);
				fill = 0;
			}
			if (own) buf = new Uint8Array(value.buffer);
		}
		if (at !== size) throw new CodedError("content-offline", "a piece is shorter than it must be");
	} finally {
		void (own ?? any)!.cancel().catch(() => {});
	}
}
