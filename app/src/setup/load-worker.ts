// SPDX-License-Identifier: 0BSD
// The worker that gets an image before its machine exists (fill.ts). The
// machine opens the same store later (mem/, image.ts).

import { faultOf, type Fault } from "../../../mem/src/codes.ts";
import { Codec } from "../../../mem/src/codec.ts";
import { opfsDir } from "../../../mem/src/files.ts";
import { CachedImage } from "../../../mem/src/image.ts";
import { BUCKET, placeOf } from "../content.ts";
import { PartsFile } from "../parts.ts";
import { base64Bytes, type Named } from "../release.ts";
import { fill } from "./fill.ts";

export interface LoadOrder {
	image: Named;
	places: string[];
	/** The bytes of codec.wasm. */
	codec: ArrayBuffer;
	/** Get only so many bytes from the start of the image, and its last piece. */
	first?: number;
	/** Only say how much is here. */
	look?: boolean;
}
export type LoadReport = { t: "bytes"; done: number } | { t: "done" } | { t: "error"; error: Fault };

async function load({ image, places, codec, first, look }: LoadOrder, tell: (done: number) => void): Promise<void> {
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
		await fill(im, { piece: file.piece, first, on: done, why: () => last });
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
