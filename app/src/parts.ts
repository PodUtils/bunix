// SPDX-License-Identifier: 0BSD
// Reads a large part of a release, which the build cut in pieces. Each
// request is for one whole piece: many static hosts send the whole file when
// a page asks for a range of it (Cloudflare Workers does), so ranges save
// nothing there.

import { CHUNK } from "../../mem/src/chunkstore.ts";
import { CodedError } from "../../mem/src/codes.ts";
import { chunkIsRight } from "../../mem/src/image-source.ts";
import { base64Bytes, contentPath, pieceName, type Digest } from "./release.ts";
import { atSite, SiteBusy, waitUntil } from "./site-limit.ts";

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
/**
 * A place that needs longer than this for one chunk is left for another one,
 * also when it sends a byte now and then. Each time all get more time, because
 * the line of the user can be the slow part.
 */
const CHUNK_MS = 60_000, LONGEST_MS = 16 * CHUNK_MS;
class TooSlow extends CodedError {}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The body of a piece from one place. Nobody has checked its bytes. */
interface Answer {
	/** Not only its body: some engines end the body when nobody holds the answer. */
	r: Response;
	/** Ends the request. */
	stop: AbortController;
}

/** A piece that was asked for before its turn, and the place that has to give it. */
interface Early {
	place: string;
	answer: Promise<Answer>;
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
	#chunkMs: number;
	/** Called with the count of bytes that arrived and are right. */
	onBytes: (n: number) => void = () => {};

	/** `places`: addresses of directories with c/. */
	constructor(file: Pieces, places: readonly string[], doFetch: Fetch = (...a) => fetch(...a), silentMs = SILENT_MS, chunkMs = CHUNK_MS) {
		this.file = file;
		this.piece = file.piece ?? file.bytes;
		this.count = Math.ceil(file.bytes / this.piece);
		this.#places = [...places];
		this.#fetch = doFetch;
		this.#hashes = file.chunks ? base64Bytes(file.chunks) : null;
		this.#silentMs = silentMs;
		this.#chunkMs = chunkMs;
	}

	/** Ask one place for piece `i`. */
	async #ask(i: number, place: string, init: RequestInit): Promise<Answer> {
		const path = contentPath(this.file.digest, pieceName(i, this.piece));
		// No copy in the HTTP cache: what is of use later is in the store of the image.
		const stop = new AbortController(), signal = init.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
		const url = new URL(path, place);
		const r = await atSite(url, signal, () => inTime(this.#fetch(url.href, { cache: "no-store", ...init, signal }), this.#silentMs, stop));
		// Some hosts give a page of text for a file that is not there.
		if (r.status === 200 && r.body && !/^text\/html/.test(r.headers.get("content-type") ?? "")) return { stop, r };
		stop.abort();
		throw new CodedError("content-missing", `${path}: HTTP ${r.status}`);
	}

	/**
	 * The chunks of piece `i` after the first `state.got` ones, each one good
	 * until the next step. A place with an error, too few bytes, wrong bytes or
	 * no bytes is left at once, and the next one goes on where it stopped. When
	 * no place has the rest, this throws.
	 */
	async *#chunks(i: number, state: { got: number }, init: RequestInit, early?: Early): AsyncGenerator<Bytes, void> {
		for (;;) {
			try {
				return yield* this.#fromPlaces(i, state, init, early);
			} catch (e) {
				if (!(e instanceof SiteBusy)) throw e;
				await waitUntil(Math.max(Date.now() + 250, e.until), init.signal);
				early = undefined;
			}
		}
	}

	async *#fromPlaces(i: number, state: { got: number }, init: RequestInit, early?: Early): AsyncGenerator<Bytes, void> {
		const at = i * this.piece / CHUNK, size = Math.min(this.piece, this.file.bytes - i * this.piece), first = early?.place;
		let last: unknown, busy: SiteBusy | undefined;
		for (const place of first === undefined ? [...this.#places] : [first, ...this.#places.filter((p) => p !== first)]) {
			let a: Answer | null = null;
			try {
				a = await (early && place === first ? early.answer : this.#ask(i, place, init));
				let n = 0;
				for await (const b of cut(a, size, this.#silentMs, this.#chunkMs)) {
					if (n++ < state.got) continue;
					if (this.#hashes && !(await chunkIsRight(this.#hashes, at + state.got, b))) throw new CodedError("content-damaged", `piece ${i} of ${this.file.digest}`);
					state.got++;
					this.onBytes(b.length);
					yield b;
				}
				if (this.#places[0] !== place) this.#places = [place, ...this.#places.filter((p) => p !== place)];
				return;
			} catch (e) {
				init.signal?.throwIfAborted();
				last = e;
				if (e instanceof SiteBusy) {
					if (!busy || e.until < busy.until) busy = e;
					continue;
				}
				if (e instanceof TooSlow) this.#chunkMs = Math.min(LONGEST_MS, this.#chunkMs * 2);
				// This place is the last one from now on.
				this.#places = [...this.#places.filter((p) => p !== place), place];
			} finally {
				a?.stop.abort();
			}
		}
		throw busy ?? last;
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
		const stop = new AbortController(), chunks = this.#all(tries, stop);
		return new ReadableStream({
			async pull(ctl) {
				const { value, done } = await chunks.next();
				if (done) ctl.close();
				else ctl.enqueue(value.slice());
			},
			cancel: () => stop.abort(),
		});
	}

	async *#all(tries: number, stop: AbortController): AsyncGenerator<Bytes, void> {
		const asked = new Map<number, Early>(), init: RequestInit = { signal: stop.signal };
		try {
			for (let i = 0; i < this.count; i++) {
				const state = { got: 0 };
				for (let failed = 0; ;) {
					// Those after this one also start now.
					for (let k = i + 1; k < Math.min(this.count, i + AHEAD); k++) if (!asked.has(k)) this.#early(asked, k, init);
					const before = state.got, early = asked.get(i);
					asked.delete(i);
					try {
						yield* this.#chunks(i, state, init, early);
						break;
					} catch (e) {
						if (state.got > before) failed = 0;
						if (stop.signal.aborted || ++failed > (i || state.got ? tries : 1)) throw e;
						await wait(200 * 2 ** failed);
					}
				}
			}
		} finally {
			// Requests for pieces that nobody reads any more.
			stop.abort();
		}
	}

	#early(asked: Map<number, Early>, k: number, init: RequestInit): void {
		const place = this.#places[0]!, answer = this.#ask(k, place, init);
		answer.catch(() => {});
		asked.set(k, { place, answer });
	}
}

/** `p`, or an error after `ms`, and then the request ends too. */
async function inTime<T>(p: Promise<T>, ms: number, stop: AbortController, error = () => new CodedError("content-offline", `no byte in ${ms} ms`)): Promise<T> {
	let late: ReturnType<typeof setTimeout>;
	const silent = new Promise<never>((_, no) => {
		late = setTimeout(() => {
			no(error());
			stop.abort();
		}, ms);
	});
	return Promise.race([p, silent]).finally(() => clearTimeout(late));
}

/**
 * A stream of exactly `size` bytes, in chunks of CHUNK bytes (the last one can
 * be shorter). All of them are in one buffer: a worker that runs wasm collects
 * old buffers late, and an image left 200 MB of them behind.
 */
async function* cut({ r, stop }: Answer, size: number, silentMs: number, chunkMs: number): AsyncGenerator<Bytes, void> {
	let own: ReadableStreamBYOBReader | null = null, any: ReadableStreamDefaultReader<Bytes> | null = null;
	const s = r.body as ReadableStream<Bytes>;
	try {
		own = s.getReader({ mode: "byob" });
	} catch {
		// Not a stream of bytes.
		any = s.getReader();
	}
	const chunk = new Uint8Array(Math.min(CHUNK, size));
	// The time that the reader of the chunks needs does not count.
	let buf = new Uint8Array(65536), fill = 0, at = 0, end = performance.now() + chunkMs;
	try {
		for (;;) {
			const left = Math.max(0, end - performance.now()), slow = left < silentMs ? () => new TooSlow("content-offline", `a chunk needs more than ${chunkMs} ms`) : undefined;
			const { value, done } = await inTime<ReadableStreamReadResult<Bytes>>(own ? own.read(buf) as Promise<ReadableStreamReadResult<Bytes>> : any!.read(), Math.min(left, silentMs), stop, slow);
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
				end = performance.now() + chunkMs;
			}
			if (own) buf = new Uint8Array(value.buffer);
		}
		if (at !== size) throw new CodedError("content-offline", "a piece is shorter than it must be");
	} finally {
		void (own ?? any)!.cancel().catch(() => {});
	}
}
