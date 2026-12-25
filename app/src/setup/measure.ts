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
	const signal = AbortSignal.timeout(GIVE_UP_MS), begun = performance.now();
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
	const net = signal.aborted ? null : await byNetwork(image, begun);
	if (net) return net;
	const ms = last - first;
	return ms > 5 && bytes > 100_000 ? bytes / ms * 1000 : null;
}

/**
 * The same by the clock of the network, which does not wait for the page. A
 * page that is busy reads all bytes in one go at the end: by its own clock the
 * line is then many times too quick, or there is no time at all. Null: the
 * browser does not say it, for example for another host.
 */
async function byNetwork(image: Named, begun: number): Promise<number | null> {
	for (let i = 0; i < 10; i++) {
		const all = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((e) => e.startTime >= begun && e.name.includes(image.digest) && e.responseStart > 0 && e.responseEnd > e.responseStart && e.decodedBodySize > 0);
		if (all.length >= PIECES) {
			const ms = Math.max(...all.map((e) => e.responseEnd)) - Math.min(...all.map((e) => e.responseStart));
			return all.reduce((n, e) => n + e.decodedBodySize, 0) / ms * 1000;
		}
		// The entry can come a moment after the last byte.
		await new Promise((r) => setTimeout(r, 50));
	}
	return null;
}
