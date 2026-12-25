// SPDX-License-Identifier: 0BSD
// Gets all parts of a plan: the small ones into the cache of the page, the
// images into their chunk stores. What is here already is not loaded again,
// whoever brought it. Of the image of the system only the bytes of the first
// start come: they are at its beginning, and in its last piece. The machine gets the rest while the
// user goes on, so that a slow line does not hold up the first start.

import { asError, CodedError, faultOf } from "../../../mem/src/codes.ts";
import type { Content } from "../content.ts";
import { part, type Digest, type Named, type Release } from "../release.ts";
import { early } from "./catalog.ts";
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

/** A small part must come in this time, and an image must grow in it: a minute, and 20 KB a second. A line that is open and silent is a lost line. */
const SILENT_MS = 60_000, limit = (bytes: number): number => SILENT_MS + bytes / 20;

/** `work`, but a stop or a silence ends the wait for it. What it still does harms nobody: the cache has each file under its hash. */
function within<T>(stop: AbortSignal, ms: number, work: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const end = () => {
			clearTimeout(late);
			stop.removeEventListener("abort", no);
		}, no = () => {
			end();
			reject(stop.reason as Error);
		};
		const late = setTimeout(() => {
			end();
			reject(new CodedError("content-offline", `nothing came for ${Math.round(ms / 1000)} s`));
		}, ms);
		if (stop.aborted) return no();
		stop.addEventListener("abort", no);
		work.then((x) => (end(), resolve(x)), (e) => (end(), reject(e as Error)));
	});
}

/** Images are large and have a store of their own. */
const isImage = (p: Named) => p.role === "image" || p.role === "layer";

/** A layer did not come. The user can go on without its programs. */
export class LayerFault extends CodedError {
	readonly layer: Digest;
	constructor(layer: Digest, e: unknown) {
		const { code, detail } = faultOf(e);
		super(code, detail, { cause: e });
		this.layer = layer;
	}
}

export async function loadParts(o: LoadOptions): Promise<void> {
	const all = [...new Set(o.parts)].map((d) => part(o.release, d)), sum = all.reduce((n, p) => n + early(p), 0), have = o.have ?? new Map<Digest, number>();
	for (const d of have.keys()) if (!o.parts.includes(d)) have.delete(d);
	const on = (p: Named, done: number, tell = true) => {
		have.set(p.digest, Math.min(done, early(p)));
		o.onPart?.(p, done);
		if (tell) o.on([...have.values()].reduce((a, b) => a + b, 0), sum);
	};
	// First what is here, so that the count starts there and not at zero. An image needs the codec for that.
	const small = all.filter((x) => !isImage(x)), images = all.filter(isImage);
	for (const p of small) on(p, await o.content.has(p) ? p.bytes : 0, false);
	const known = await within(o.stop, SILENT_MS, o.codec()).catch(() => null);
	o.stop.throwIfAborted();
	if (known) for (const p of images) await image(o, p, known, (done) => on(p, done, false), true);
	if (have.size) o.on([...have.values()].reduce((a, b) => a + b, 0), sum);
	for (const p of small) {
		await within(o.stop, limit(p.bytes), o.content.keep(p));
		on(p, p.bytes);
	}
	const codec = known ?? await within(o.stop, SILENT_MS, o.codec());
	for (const p of images) await image(o, p, codec, (done) => on(p, done)).catch((e: Error) => { throw p.role === "layer" ? new LayerFault(p.digest, e) : e; });
}

/** How much of an image is here, in bytes. */
export function imageHere(p: Named, codec: ArrayBuffer, makeWorker: () => Worker): Promise<number> {
	let n = 0;
	return image({ makeWorker, stop: AbortSignal.timeout(20_000), content: { places: [] } }, p, codec, (done) => (n = done), true).then(() => n);
}

type ImageOptions = Pick<LoadOptions, "makeWorker" | "stop"> & { content: Pick<Content, "places"> };

function image(o: ImageOptions, p: Named, codec: ArrayBuffer, on: (done: number) => void, look = false): Promise<void> {
	return new Promise((resolve, reject) => {
		o.stop.throwIfAborted();
		const w = o.makeWorker(), end = () => {
			clearTimeout(late);
			o.stop.removeEventListener("abort", stop);
			w.terminate();
		};
		const stop = () => {
			end();
			reject(o.stop.reason as Error);
		};
		let late: ReturnType<typeof setTimeout> | undefined;
		const alive = () => {
			clearTimeout(late);
			late = setTimeout(() => {
				end();
				reject(new CodedError("content-offline", `the image did not grow for ${SILENT_MS / 1000} s`));
			}, SILENT_MS);
		};
		alive();
		o.stop.addEventListener("abort", stop);
		w.onerror = (e) => {
			end();
			reject(new CodedError("worker-failed", e.message || "load-worker"));
		};
		let present = 0;
		w.onmessage = ({ data: m }: MessageEvent<LoadReport>) => {
			if (m.t === "bytes") {
				present = m.done;
				alive();
				on(present);
				return;
			}
			end();
			if (m.t === "error") return reject(asError(m.error));
			// Another tab fills this store now, and a machine starts only with whole layers. The base image is another thing: Linux gets what is missing.
			if (!look && p.role === "layer" && present !== p.bytes) return reject(new CodedError("disk-in-use", `another tab has ${present} of ${p.bytes} bytes of the layer`));
			if (!look && early(p) === p.bytes && present === p.bytes) on(p.bytes);
			resolve();
		};
		w.postMessage({ image: p, places: o.content.places, codec, look, ...(early(p) < p.bytes ? { first: p.first } : {}) } satisfies LoadOrder);
	});
}
