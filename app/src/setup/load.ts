// SPDX-License-Identifier: 0BSD
// Gets all parts of a plan: the small ones into the cache of the page, the
// images into their chunk stores. What is here already is not loaded again,
// whoever brought it.

import { asError, CodedError } from "../../../mem/src/codes.ts";
import type { Content } from "../content.ts";
import { part, type Digest, type Named, type Release } from "../release.ts";
import type { LoadOrder, LoadReport } from "./load-worker.ts";

export interface LoadOptions {
	release: Release;
	parts: Digest[];
	content: Content;
	/** The bytes of codec.wasm. */
	codec: () => Promise<ArrayBuffer>;
	makeWorker: () => Worker;
	stop: AbortSignal;
	/** Bytes of each part that an earlier try has seen. */
	have?: Map<Digest, number>;
	/** Bytes of all parts that are here. */
	on: (done: number, all: number) => void;
	/** The same for one part. */
	onPart?: (p: Named, done: number) => void;
}

/** Images are large and have a store of their own. */
const isImage = (p: Named) => p.role === "image" || p.role === "layer";

export async function loadParts(o: LoadOptions): Promise<void> {
	const all = o.parts.map((d) => part(o.release, d)), sum = all.reduce((n, p) => n + p.bytes, 0), have = o.have ?? new Map<Digest, number>();
	const on = (p: Named, done: number, tell = true) => {
		have.set(p.digest, done);
		o.onPart?.(p, done);
		if (tell) o.on([...have.values()].reduce((a, b) => a + b, 0), sum);
	};
	// First what is here, so that the count starts there and not at zero. An image needs the codec for that.
	const small = all.filter((x) => !isImage(x)), images = all.filter(isImage);
	for (const p of small) on(p, await o.content.has(p) ? p.bytes : 0, false);
	const early = await o.codec().catch(() => null);
	if (early) for (const p of images) await image(o, p, early, (done) => on(p, done, false), true);
	if (have.size) o.on([...have.values()].reduce((a, b) => a + b, 0), sum);
	for (const p of small) {
		o.stop.throwIfAborted();
		await o.content.keep(p);
		on(p, p.bytes);
	}
	const codec = early ?? await o.codec();
	for (const p of images) await image(o, p, codec, (done) => on(p, done));
}

function image(o: LoadOptions, p: Named, codec: ArrayBuffer, on: (done: number) => void, look = false): Promise<void> {
	return new Promise((resolve, reject) => {
		o.stop.throwIfAborted();
		const w = o.makeWorker(), end = () => {
			o.stop.removeEventListener("abort", stop);
			w.terminate();
		};
		const stop = () => {
			end();
			reject(o.stop.reason as Error);
		};
		o.stop.addEventListener("abort", stop);
		w.onerror = (e) => {
			end();
			reject(new CodedError("worker-failed", e.message || "load-worker"));
		};
		w.onmessage = ({ data: m }: MessageEvent<LoadReport>) => {
			if (m.t === "bytes") return on(m.done);
			end();
			if (m.t === "error") return reject(asError(m.error));
			if (!look) on(p.bytes);
			resolve();
		};
		w.postMessage({ image: p, places: o.content.places, codec, look } satisfies LoadOrder);
	});
}
