// SPDX-License-Identifier: 0BSD
// What a release says about an image, computed from its bytes: its hash, and
// the first 16 bytes of the hash of each chunk (pack.ts makes the same).

import { CHUNK } from "../../mem/src/chunkstore.ts";
import { treeOf, type Digest } from "./release.ts";
import { Sha256 } from "./sha256.ts";

const CHUNK_HASH = 16;

export interface Described {
	digest: Digest;
	bytes: number;
	chunks: string;
	tree: Digest;
}

export async function describe(image: Blob, onProgress: (done: number) => void = () => {}): Promise<Described> {
	const whole = new Sha256(), list: string[] = [];
	for (let at = 0; at < image.size; at += CHUNK) {
		const b = new Uint8Array(await image.slice(at, at + CHUNK).arrayBuffer()), own = crypto.subtle.digest("SHA-256", b);
		whole.update(b);
		list.push(String.fromCharCode(...new Uint8Array(await own).subarray(0, CHUNK_HASH)));
		onProgress(at + b.length);
	}
	const chunks = btoa(list.join(""));
	return { digest: whole.hex(), bytes: image.size, chunks, tree: await treeOf(chunks) };
}
