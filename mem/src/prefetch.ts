// SPDX-License-Identifier: 0BSD
// Fetches the rest of the image in the background, so that the machine works
// offline. It gives way to the guest's own reads, and does nothing while the
// user asked the browser to save data.

import type { CachedImage } from "./image.ts";

interface Connection {
	saveData?: boolean;
}

const saveData = () => !!(navigator as { connection?: Connection }).connection?.saveData;

/**
 * Resolves with true when the store is complete: all chunks are here, and
 * each one was compared with its hash. `quiet` says if the guest leaves room
 * for it now. Without a network it waits, and tries again each minute.
 */
export async function fetchRest(im: CachedImage, quiet: () => boolean, signal: AbortSignal, blocked: () => boolean = saveData): Promise<boolean> {
	const sleep = (ms: number) => new Promise<void>((r) => {
		const t = setTimeout(done, ms);
		function done() {
			clearTimeout(t);
			signal.removeEventListener("abort", done);
			r();
		}
		signal.addEventListener("abort", done);
	});
	const { store } = im;
	let fails = 0;
	for (let c = 0; c < store.chunks && !signal.aborted && !store.complete;) {
		// Another machine writes this store, and this one only reads.
		if (!store.writes) return false;
		if (!quiet() || performance.now() - im.lastMiss < 1000 || im.busy) {
			await sleep(250);
			continue;
		}
		if (store.has(c)) {
			// It is from an earlier visit. After a power cut its bytes can be missing.
			if (store.ready(c)) c++;
			else if (await im.recheck(c)) await sleep(0);
			continue;
		}
		if (blocked()) {
			await sleep(5000);
			continue;
		}
		await im.fetchRange(c, Math.min(store.chunks, c + 8), "low");
		if (store.has(c)) fails = 0;
		else await sleep(Math.min(60_000, 1000 * 2 ** ++fails));
	}
	if (!signal.aborted) store.flush();
	return store.complete;
}
