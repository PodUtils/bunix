// SPDX-License-Identifier: 0BSD
// Fetches the rest of the image in the background, so that the machine works
// offline. It gives way to the guest's own reads, and does nothing while the
// user asked the browser to save data.

import type { CachedImage } from "./image.ts";

interface Connection {
	saveData?: boolean;
}

const saveData = () => !!(navigator as { connection?: Connection }).connection?.saveData;

/** Chunks that one step asks for. A whole piece of the release has 4. */
const STEP = 8;
/** The first pause of a step that failed, and the longest one (ms). */
const FIRST = 1000, LONGEST = 60_000;
/** A guest that works without a pause still gets one step in this time (ms). */
const SLOWEST = 10_000;

/**
 * Resolves with true when the store is complete: all chunks are here, and
 * each one was compared with its hash. A step that fails is put aside with a
 * pause that grows, and the others go on: one bad part never stops the rest.
 * It ends only when all is here, when the image closes, or when another
 * machine writes this store. `quiet` says if the guest leaves room now.
 */
export async function fetchRest(im: CachedImage, quiet: () => boolean, signal: AbortSignal, blocked: () => boolean = saveData, slowest = SLOWEST): Promise<boolean> {
	const { store } = im, steps = Math.ceil(store.chunks / STEP), now = () => performance.now();
	/** Steps that failed: when to try again, and the pause before that. */
	const aside = new Map<number, { at: number; wait: number }>();
	const over = () => signal.aborted || im.closed, wake = () => im.retry();
	/** All chunks of step `s` are here and right. */
	const here = async (s: number) => {
		for (let c = s * STEP; c < Math.min(store.chunks, (s + 1) * STEP); c++) if (!store.ready(c) && !(await im.recheck(c))) return false;
		return true;
	};
	const done = new Uint8Array(steps);
	let left = steps, last = now();
	signal.addEventListener("abort", wake);
	try {
		for (let next = 0; left && !over();) {
			if (!store.writes) return false;
			// The reads of the guest go first, except when they wait for something that does not come.
			const free = quiet() && now() - im.lastMiss >= 1000 && !(im.busy && im.stuckMs < 2000);
			if (!free && now() - last < slowest) {
				await im.pause(250);
				continue;
			}
			// The next step that nobody put aside, and after them the one whose pause is over.
			while (next < steps && (done[next] || aside.has(next))) next++;
			const due = [...aside].filter(([, x]) => x.at <= now()).map(([s]) => s), s = next < steps ? next : due[0];
			if (s === undefined) {
				// Early: the user does not want to wait (retry()).
				if (await im.pause(Math.max(50, Math.min(...Array.from(aside.values(), (x) => x.at)) - now()))) for (const x of aside.values()) x.at = 0;
				continue;
			}
			let ok = await here(s);
			if (!ok && blocked()) {
				await im.pause(5000);
				continue;
			}
			if (!ok && !over()) {
				await im.fetchRange(s * STEP, Math.min(store.chunks, (s + 1) * STEP), "low");
				ok = await here(s);
			}
			if (over()) break;
			last = now();
			if (ok) {
				done[s] = 1;
				left--;
				aside.delete(s);
			} else {
				const wait = Math.min(LONGEST, (aside.get(s)?.wait ?? FIRST / 2) * 2);
				aside.set(s, { at: now() + wait, wait });
			}
			im.failed = aside.size * STEP;
			await im.pause(0);
		}
	} finally {
		signal.removeEventListener("abort", wake);
	}
	if (!over()) store.flush();
	return store.complete;
}
