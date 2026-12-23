// SPDX-License-Identifier: 0BSD
// How fast the line of this PC is: the time of two pieces of the image, which
// cannot be compressed more. It is a first guess for the wizard. The real
// download corrects it all the time (estimate.ts).

import { PartsFile } from "../parts.ts";
import type { Named } from "../release.ts";

const PIECES = 2, GIVE_UP_MS = 20_000;

/** Bytes a second, or null when the image is too small or the line too slow to say it soon. */
export async function lineSpeed(image: Named, places: readonly string[]): Promise<number | null> {
	const file = new PartsFile(image, places);
	if (file.count < PIECES + 1) return null;
	const signal = AbortSignal.timeout(GIVE_UP_MS);
	let bytes = 0, first = 0, last = 0;
	try {
		await Promise.all(Array.from({ length: PIECES }, async (_, i) => {
			for await (const b of await file.pieces(i * file.piece, Math.min((i + 1) * file.piece, image.bytes), { signal }) as unknown as AsyncIterable<Uint8Array>) {
				last = performance.now();
				// The time to the first byte is the way to the server, not the width of the line.
				if (first) bytes += b.length;
				else first = last;
			}
		}));
	} catch (e) {
		if (!signal.aborted) throw e;
	}
	const ms = last - first;
	return ms > 5 && bytes > 100_000 ? bytes / ms * 1000 : null;
}
