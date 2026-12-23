// SPDX-License-Identifier: 0BSD
// Where the bytes of an image come from, how its bytes are read from an
// answer, and how a chunk is compared with the hash of the publisher.
// image.ts asks for the bytes and keeps them.

import { CodedError } from "./codes.ts";

/** Wait for the result until close or the time limit. Zero means no time limit. */
export async function untilClosed<T>(p: Promise<T>, signal: AbortSignal, ms: number): Promise<T> {
	let end!: () => void, t: ReturnType<typeof setTimeout> | undefined;
	const stop = new Promise<never>((_, no) => {
		end = () => no(new CodedError("state", "the image is closed"));
		if (ms) t = setTimeout(() => no(new CodedError("content-offline", `no byte in ${ms} ms`)), ms);
		signal.addEventListener("abort", end);
		if (signal.aborted) end();
	});
	try {
		return await Promise.race([p, stop]);
	} finally {
		clearTimeout(t);
		signal.removeEventListener("abort", end);
	}
}

/** Where the bytes of an image come from. */
export interface ImageSource {
	/** The host gives only whole pieces of this many bytes: each read is for one of them. */
	readonly piece?: number;
	/** The source has more than one place, and ends a request itself that brings too little. Then nobody else sets a limit. */
	readonly ends?: boolean;
	/** The bytes [from, to), exactly. It rejects if they cannot come now. `signal`: nobody wants them any more. */
	read(from: number, to: number, o: { priority: "auto" | "low"; signal: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
}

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

/**
 * Reads the body of an answer into one buffer that it uses again and again.
 * The plain reader makes a new buffer for each piece, and a worker that runs
 * wasm collects them late: 215 MB of an image left 200 MB behind.
 */
export class BodyReader {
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
