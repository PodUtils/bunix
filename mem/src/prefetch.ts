// SPDX-License-Identifier: 0BSD
// Fetches the rest of the image in the background, so that the machine works
// offline. It gives way to the guest's own reads, and does nothing while the
// user asked the browser to save data.

import type { CachedImage } from "./image.ts";

interface Connection {
	saveData?: boolean;
}

const saveData = () => !!(navigator as { connection?: Connection }).connection?.saveData;

/** Resolves with true when the store is complete. `quiet` says if the guest leaves room for it now. */
export async function fetchRest(im: CachedImage, quiet: () => boolean, signal: AbortSignal, blocked: () => boolean = saveData): Promise<boolean> {
	const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
	const { store } = im;
	let fails = 0;
	for (let c = 0; c < store.chunks && !signal.aborted;) {
		if (store.has(c)) {
			c++;
			continue;
		}
		if (blocked() || !quiet() || performance.now() - im.lastMiss < 1000 || im.busy) {
			await sleep(blocked() ? 5000 : 250);
			continue;
		}
		await im.fetchRange(c, Math.min(store.chunks, c + 8), "low");
		if (store.has(c)) fails = 0;
		else if (im.changed || ++fails > 20) return false;
		else await sleep(Math.min(60_000, 1000 * 2 ** fails));
	}
	return store.complete;
}
