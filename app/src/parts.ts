// SPDX-License-Identifier: 0BSD
// Reads a large part of a release, which the build cut in pieces. Each
// request is for one whole piece: many static hosts send the whole file when
// a page asks for a range of it (Cloudflare Workers does), so ranges save
// nothing there.

import { CHUNK } from "../../mem/src/chunkstore.ts";
import { CodedError } from "../../mem/src/codes.ts";
import { chunkIsRight } from "../../mem/src/image.ts";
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
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PartsFile {
	readonly file: Pieces;
	readonly piece: number;
	readonly count: number;
	/** The places, the one that answered last first. */
	#places: string[];
	#fetch: Fetch;
	/** Called with the count of bytes that arrived. */
	onBytes: (n: number) => void = () => {};

	/** `places`: addresses of directories with c/. */
	constructor(file: Pieces, places: readonly string[], doFetch: Fetch = (...a) => fetch(...a)) {
		this.file = file;
		this.piece = file.piece ?? file.bytes;
		this.count = Math.ceil(file.bytes / this.piece);
		this.#places = [...places];
		this.#fetch = doFetch;
	}

	/** The body of piece `i` as the network gives it. Nobody has checked its bytes. */
	async get(i: number, init: RequestInit = {}): Promise<ReadableStream<Bytes>> {
		const path = contentPath(this.file.digest, pieceName(i, this.piece));
		let last: unknown = new CodedError("content-missing", path);
		for (const place of [...this.#places]) {
			try {
				// No copy in the HTTP cache: what is of use later is in the store of the image.
				const r = await this.#fetch(new URL(path, place).href, { cache: "no-store", ...init });
				// Some hosts give a page of text for a file that is not there.
				if (r.status === 200 && r.body && !/^text\/html/.test(r.headers.get("content-type") ?? "")) {
					if (this.#places[0] !== place) this.#places = [place, ...this.#places.filter((p) => p !== place)];
					return r.body;
				}
				void r.body?.cancel().catch(() => {});
				last = new CodedError("content-missing", `${path}: HTTP ${r.status}`);
			} catch (e) {
				last = e;
			}
		}
		throw last;
	}

	/** Ask this place last from now on: it sent wrong bytes. */
	#doubt(): void {
		this.#places.push(this.#places.shift()!);
	}

	/** The bytes [from, to), which are whole pieces, for the image cache. */
	async pieces(from: number, to: number, init: RequestInit = {}): Promise<ReadableStream<Bytes>> {
		const i = from / this.piece;
		if (!Number.isInteger(i) || to !== Math.min(from + this.piece, this.file.bytes)) throw new CodedError("state", `bytes ${from} to ${to} are not a piece`);
		const body = await this.get(i, init);
		this.onBytes(to - from);
		return body;
	}

	/**
	 * The whole file. Each chunk is compared with its hash before anybody gets
	 * it. After a break of the connection, or wrong bytes, the piece is asked
	 * for again; a file that does not even start, once.
	 */
	all(tries = 5): ReadableStream<Bytes> {
		const stop = new AbortController(), chunks = this.#all(tries, stop.signal);
		return new ReadableStream({
			async pull(ctl) {
				const { value, done } = await chunks.next();
				if (done) ctl.close();
				else ctl.enqueue(value);
			},
			cancel: () => stop.abort(),
		});
	}

	async *#all(tries: number, signal: AbortSignal): AsyncGenerator<Bytes, void> {
		const hashes = this.file.chunks ? base64Bytes(this.file.chunks) : null, asked = new Map<number, Promise<ReadableStream<Bytes>>>();
		// `got`: chunks of piece i that the reader has.
		for (let i = 0, got = 0, failed = 0; i < this.count;) {
			for (let k = i; k < Math.min(this.count, i + AHEAD); k++) if (!asked.has(k)) {
				const p = this.get(k, { signal });
				p.catch(() => {});
				asked.set(k, p);
			}
			try {
				let n = 0;
				for await (const b of cut(await asked.get(i)!, Math.min(this.piece, this.file.bytes - i * this.piece))) {
					if (n++ < got) continue;
					if (hashes && !(await chunkIsRight(hashes, i * this.piece / CHUNK + got, b))) {
						this.#doubt();
						throw new CodedError("content-damaged", `piece ${i} of ${this.file.digest}`);
					}
					got++;
					failed = 0;
					this.onBytes(b.length);
					yield b;
				}
				asked.delete(i++);
				got = 0;
			} catch (e) {
				if (signal.aborted || ++failed > (i || got ? tries : 1)) throw e;
				asked.delete(i);
				await wait(200 * 2 ** failed);
			}
		}
	}
}

/** A stream of exactly `size` bytes, in chunks of CHUNK bytes (the last one can be shorter). */
async function* cut(s: ReadableStream<Bytes>, size: number): AsyncGenerator<Bytes, void> {
	const r = s.getReader();
	let chunk = new Uint8Array(Math.min(CHUNK, size)), fill = 0, at = 0;
	try {
		for (;;) {
			const { value, done } = await r.read();
			if (done) break;
			if (at + value.length > size) throw new CodedError("content-damaged", "a piece is longer than it must be");
			at += value.length;
			for (let o = 0; o < value.length;) {
				const n = Math.min(chunk.length - fill, value.length - o);
				chunk.set(value.subarray(o, o + n), fill);
				o += n;
				fill += n;
				if (fill < chunk.length) continue;
				yield chunk;
				chunk = new Uint8Array(Math.min(CHUNK, size - at + value.length - o));
				fill = 0;
			}
		}
		if (at !== size) throw new CodedError("content-offline", "a piece is shorter than it must be");
	} finally {
		void r.cancel().catch(() => {});
	}
}
