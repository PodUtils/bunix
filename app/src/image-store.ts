// SPDX-License-Identifier: 0BSD
// An import and the store of an image, which other machines share. The hashes
// come from a release of the site, or from a complete read of the image
// (image-hash.ts), never from the file.

import { CHUNK, type ChunkStore } from "../../mem/src/chunkstore.ts";
import { CodedError, faultOf, type Fault } from "../../mem/src/codes.ts";
import { chunkIsRight } from "../../mem/src/image-source.ts";
import { base64Bytes, type Named } from "./release.ts";

/** The whole image is in the store, and each chunk of it can be read: after a power cut the index can say more than the data has. */
export function holdsAll(store: ChunkStore, p: Pick<Named, "digest">): boolean {
	if (store.id?.sha256 !== p.digest || !store.complete) return false;
	for (let i = 0; i < store.chunks; i++) if (!store.load(i)) return false;
	return true;
}

/**
 * Read all of an image that a file brings, compare each chunk, and keep what
 * the store does not have. `only`: the site does not have the image, so all of
 * it must be here at the end. The result: all of it is in the store.
 */
export async function keepImage(from: Blob, p: Named, store: ChunkStore, only: boolean, onProgress: (done: number) => void = () => {}, onIncomplete?: (fault: Fault) => void): Promise<boolean> {
	if (from.size !== p.bytes || !p.chunks) throw new CodedError("content-damaged", `the image in the file has ${from.size} bytes`);
	const hashes = base64Bytes(p.chunks);
	for (let i = 0; i * CHUNK < p.bytes; i++) {
		const b = new Uint8Array(await from.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer());
		if (!(await chunkIsRight(hashes, i, b))) throw new CodedError("content-damaged", `chunk ${i} of the image in the file`);
		onProgress(i * CHUNK);
		// Not before the first good chunk: a wrong file changes nothing.
		if (store.id?.sha256 !== p.digest) await store.reset({ sha256: p.digest, size: p.bytes });
		// The good bytes are here now, so a kept chunk is read and not only looked up.
		if (store.load(i)) {
			if (store.by && store.ready(i)) continue;
			// The store has its own checksum. Compare with the file we just checked.
			if (b.every((v, at) => v === store.codec.raw[at])) {
				store.confirm(i);
				continue;
			}
			store.forget(i);
		}
		// A machine that runs on the same image writes the store. The site can still have the chunk.
		if (!store.writes && !only) continue;
		store.codec.raw.set(b);
		if (!store.store(i)) throw new CodedError(store.writes ? "disk-full" : "disk-in-use", "the image cannot be kept");
	}
	try {
		return await store.finish(true);
	} catch (e) {
		if (only) throw e;
		onIncomplete?.(faultOf(e));
		return false;
	}
}
