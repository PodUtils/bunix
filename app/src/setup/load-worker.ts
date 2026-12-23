// SPDX-License-Identifier: 0BSD
// Fills the chunk store of an image while no machine uses it. The store
// takes one chunk after the other, each with its hash, so a visit that was cut
// goes on with the chunks that are missing. The machine opens the same store
// later (mem/, image.ts).

import { CodedError, faultOf, type Fault } from "../../../mem/src/codes.ts";
import { Codec } from "../../../mem/src/codec.ts";
import { opfsDir } from "../../../mem/src/files.ts";
import { CachedImage } from "../../../mem/src/image.ts";
import { BUCKET, placeOf } from "../content.ts";
import { PartsFile } from "../parts.ts";
import { base64Bytes, type Named } from "../release.ts";

export interface LoadOrder {
	image: Named;
	places: string[];
	/** The bytes of codec.wasm. */
	codec: ArrayBuffer;
	/** Only say how much is here. */
	look?: boolean;
}
export type LoadReport = { t: "bytes"; done: number } | { t: "done" } | { t: "error"; error: Fault };

/** Pieces on their way at the same time: the way to a server is long for some users. */
const AHEAD = 6;

async function load({ image, places, codec, look }: LoadOrder, tell: (done: number) => void): Promise<void> {
	const file = new PartsFile(image, places);
	let last: unknown = null;
	const im = await CachedImage.open({
		id: { sha256: image.digest, size: image.bytes }, hashes: image.chunks ? base64Bytes(image.chunks) : null, dir: await opfsDir(placeOf(image), BUCKET), codec: new Codec(codec),
		source: { piece: file.piece, read: (from, to, { priority }) => file.pieces(from, to, { priority }).catch((e) => { throw last = e; }) },
	});
	let ticks: ReturnType<typeof setInterval> | undefined;
	try {
		const { store } = im, size = store.length(0), done = () => tell(Math.min(image.bytes, store.count * size));
		done();
		if (look) return;
		// Between two pieces the store grows chunk by chunk.
		ticks = setInterval(done, 1000);
		const unit = file.piece / size, some = (a: number, b: number, is: (c: number) => boolean) => { for (let c = a; c < b; c++) if (is(c)) return true; return false; };
		const all = (a: number, b: number) => !some(a, b, (c) => !store.has(c));
		let next = 0, bad: unknown = null;
		const lane = async () => {
			while (!bad && next < store.chunks) {
				const from = next, to = Math.min(store.chunks, from + unit);
				next = to;
				if (all(from, to)) continue;
				await im.fetchRange(from, to);
				if (all(from, to)) done();
				// A chunk that is only in RAM has come, and the store had no room for it. Any other one did not come, or came with wrong bytes.
				else if (some(from, to, (c) => !store.has(c) && !!im.ram.get(c))) bad ??= new CodedError("disk-full", `chunks from ${from} did not fit`);
				else bad ??= im.stats().refused ? new CodedError("content-damaged", `chunks from ${from}`) : last ?? new CodedError("content-offline", `chunks from ${from} did not come`);
			}
		};
		await Promise.all(Array.from({ length: AHEAD }, lane));
		if (bad) throw bad;
		store.flush();
		if (!store.complete) throw new CodedError("content-damaged", "the image is not complete");
	} finally {
		clearInterval(ticks);
		im.close();
	}
}

const scope = globalThis as unknown as { document?: unknown; onmessage: ((e: MessageEvent<LoadOrder>) => void) | null; postMessage(m: LoadReport): void };
if (typeof scope.document === "undefined" && "WorkerGlobalScope" in globalThis) scope.onmessage = ({ data }) => {
	let last = -Infinity, said = -1;
	load(data, (done) => {
		const now = performance.now();
		// The first count is always of use, and one that did not change says that nothing comes.
		if (done === said || said >= 0 && now - last < 200 && done < data.image.bytes) return;
		last = now;
		said = done;
		scope.postMessage({ t: "bytes", done });
	}).then(() => scope.postMessage({ t: "done" }), (e) => scope.postMessage({ t: "error", error: faultOf(e) }));
};
