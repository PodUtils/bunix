// SPDX-License-Identifier: 0BSD
// Reads a file that the build cut in parts (site.ts, Parts). A static host
// needs no Range support: a host that ignores the range sends the whole part,
// and the browser's HTTP cache keeps it for the next read.

import type { Parts } from "./site.ts";

type Fetch = typeof fetch;
export const partName = (i: number): string => String(i).padStart(4, "0");

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PartsFile {
	readonly parts: Parts;
	readonly base: string;
	#fetch: Fetch;
	/** The host sends whole parts. */
	#whole = false;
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
		let at = from, reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | null = null, skip = 0, left = 0;
		return new ReadableStream({
			pull: async (ctl) => {
				for (;;) {
					if (at >= to) return void ctl.close();
					if (!reader) {
						const i = Math.floor(at / this.parts.part), start = i * this.parts.part;
						const end = Math.min(to, start + this.parts.part, this.parts.size);
						[reader, skip] = await this.#open(i, at - start, end - start, signal);
						left = end - at;
					}
					const { value, done } = await reader.read();
					if (done) throw new Error(`${this.parts.dir}: a part is shorter than ${this.parts.part} bytes`);
					const bytes = value.subarray(Math.min(skip, value.length)).subarray(0, left);
					skip -= Math.min(skip, value.length);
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

	/** The body of part `i` from byte `from` to `to`, and how many bytes to skip in it. */
	async #open(i: number, from: number, to: number, signal?: AbortSignal | null): Promise<[ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>, number]> {
		const url = this.url + partName(i), size = Math.min(this.parts.part, this.parts.size - i * this.parts.part);
		const all = from === 0 && to === size;
		const init: RequestInit = { signal: signal ?? null, cache: this.#whole ? "force-cache" : "no-store" };
		if (!all && !this.#whole) init.headers = { range: `bytes=${from}-${to - 1}` };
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
			return [r.body!.getReader(), 0];
		}
		if (!all) this.#whole = true;
		return [r.body!.getReader(), from];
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
		return new Response(to === from + 1 ? new Uint8Array(1) : this.read(from, to, init?.signal), { status: 206, headers });
	};
}
