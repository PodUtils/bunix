// SPDX-License-Identifier: 0BSD
// Reads a file that the build cut in parts (site.ts, Parts). A static host
// needs no Range support: when a host sends the whole part for a range, the
// newest two parts stay in memory for some seconds, because the next read is
// often in the same part.

import type { Parts } from "./site.ts";

type Fetch = typeof fetch;
export const partName = (i: number): string => String(i).padStart(4, "0");

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PartsFile {
	readonly parts: Parts;
	readonly base: string;
	#fetch: Fetch;
	/** The host sends whole parts: the newest ones. */
	#whole: Map<number, Promise<Uint8Array<ArrayBuffer>>> | null = null;
	#forget: ReturnType<typeof setTimeout> | undefined;
	/** Called with the count of bytes that arrived. */
	onBytes: (n: number) => void = () => {};

	constructor(parts: Parts, base: string, doFetch: Fetch = (...a) => fetch(...a)) {
		this.parts = parts;
		this.base = base.replace(/\/*$/, "/");
		this.#fetch = doFetch;
	}

	get url(): string {
		return new URL(`${this.parts.dir}/`, this.base).href;
	}

	/** The bytes [from, to) as a stream. An error of the network is an error of the stream. */
	read(from: number, to: number, signal?: AbortSignal | null): ReadableStream<Uint8Array<ArrayBuffer>> {
		let at = from, reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | null = null, left = 0;
		return new ReadableStream({
			pull: async (ctl) => {
				for (;;) {
					if (at >= to) return void ctl.close();
					if (!reader) {
						const i = Math.floor(at / this.parts.part), start = i * this.parts.part;
						const end = Math.min(to, start + this.parts.part, this.parts.size);
						reader = (await this.#body(i, at - start, end - start, signal)).getReader();
						left = end - at;
					}
					const { value, done } = await reader.read();
					if (done) throw new Error(`${this.parts.dir}: a part is shorter than ${this.parts.part} bytes`);
					const bytes = value.subarray(0, left);
					if (!bytes.length) continue;
					at += bytes.length;
					left -= bytes.length;
					if (!left) {
						void reader.cancel().catch(() => {});
						reader = null;
					}
					this.onBytes(bytes.length);
					return void ctl.enqueue(bytes);
				}
			},
			cancel: () => void reader?.cancel().catch(() => {}),
		});
	}

	/** Keep whole part `i` for the next reads. */
	#keep(i: number, get: () => Promise<Uint8Array<ArrayBuffer>>): Promise<Uint8Array<ArrayBuffer>> {
		const kept = this.#whole ??= new Map();
		let p = kept.get(i);
		if (!p) {
			p = get();
			p.catch(() => kept.delete(i));
		}
		kept.delete(i);
		kept.set(i, p);
		while (kept.size > 2) kept.delete(kept.keys().next().value!);
		clearTimeout(this.#forget);
		this.#forget = setTimeout(() => kept.clear(), 5000);
		return p;
	}

	/** The bytes [from, to) of part `i`. */
	async #body(i: number, from: number, to: number, signal?: AbortSignal | null): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
		const url = this.url + partName(i), size = Math.min(this.parts.part, this.parts.size - i * this.parts.part);
		const all = from === 0 && to === size;
		const cut = (b: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array<ArrayBuffer>> => {
			if (b.length !== size) throw new Error(`${url}: the part has ${b.length} bytes, not ${size}: it is shorter or longer than the build says`);
			return new Response(b.subarray(from, to)).body as ReadableStream<Uint8Array<ArrayBuffer>>;
		};
		if (this.#whole && !all) return cut(await this.#keep(i, async () => {
			// The HTTP cache keeps a whole part, so that a later read of it needs no network.
			const r = await this.#fetch(url, { cache: "force-cache" });
			if (r.status !== 200) throw new Error(`${url}: HTTP ${r.status}`);
			return new Uint8Array(await r.arrayBuffer());
		}));
		const init: RequestInit = { signal: signal ?? null, cache: "no-store" };
		if (!all) init.headers = { range: `bytes=${from}-${to - 1}` };
		const r = await this.#fetch(url, init);
		// Some hosts give a page of text for a file that is not there.
		const bad = !r.ok || !r.body || /^text\/html/.test(r.headers.get("content-type") ?? "");
		if (bad) {
			void r.body?.cancel().catch(() => {});
			throw new Error(`${url}: HTTP ${r.status}`);
		}
		if (r.status === 206) {
			const m = /^bytes (\d+)-(\d+)\//.exec(r.headers.get("content-range") ?? "");
			if (m && (Number(m[1]) !== from || Number(m[2]) !== to - 1)) throw new Error(`${url}: another range than the one that was asked for`);
			return r.body!;
		}
		if (!all) return cut(await this.#keep(i, async () => new Uint8Array(await r.arrayBuffer())));
		return r.body!;
	}

	/** The whole file. A break of the connection is tried again at the byte where it stopped; a file that does not even start, once. */
	all(tries = 5): ReadableStream<Uint8Array<ArrayBuffer>> {
		let at = 0, inner = this.read(0, this.parts.size).getReader(), failed = 0;
		return new ReadableStream({
			pull: async (ctl) => {
				for (;;) {
					try {
						const { value, done } = await inner.read();
						if (done) return void ctl.close();
						at += value.length;
						failed = 0;
						return void ctl.enqueue(value);
					} catch (e) {
						if (++failed > (at ? tries : 1)) throw e;
						await wait(200 * 2 ** failed);
						inner = this.read(at, this.parts.size).getReader();
					}
				}
			},
			cancel: () => void inner.cancel().catch(() => {}),
		});
	}

	/**
	 * A fetch() for the CachedImage of mem/, which asks for ranges of one
	 * address. The first byte is its question for the size; the build knows
	 * the size, so that costs no request and works offline.
	 */
	readonly fetch: Fetch = async (_input, init) => {
		const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get("range") ?? "");
		if (!m) throw new TypeError("only ranges");
		const from = Number(m[1]), to = Math.min(Number(m[2]) + 1, this.parts.size);
		const headers = { "content-range": `bytes ${from}-${to - 1}/${this.parts.size}`, etag: `"${this.parts.sha256}"` };
		const answer = (body: BodyInit) => new Response(body, { status: 206, headers });
		if (to === from + 1) return answer(new Uint8Array(1));
		const { part } = this.parts, i = Math.floor(from / part);
		if (Math.floor((to - 1) / part) !== i) return answer(this.read(from, to, init?.signal));
		// In one part: the body of the network as it is, which the caller can read without garbage.
		const body = await this.#body(i, from - i * part, to - i * part, init?.signal);
		this.onBytes(to - from);
		return answer(body);
	};
}
