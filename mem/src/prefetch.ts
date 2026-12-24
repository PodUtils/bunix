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
/** The steps come one after the other. One that takes longer than this (ms) does not hold up the next one, up to so many. */
const HANGS = 3000, OPEN = 4;

/**
 * Resolves with true when the store is complete: all chunks are here, each
 * one was compared with its hash, and the drive has them. A step that fails is
 * put aside with a pause that grows, and the others go on: one bad part never
 * stops the rest. It ends only when all is here, or when the image closes.
 * `quiet` says if the guest leaves room now. When another machine writes this
 * store, this one loads nothing, and waits for what the other one brings.
 */
export async function fetchRest(im: CachedImage, quiet: () => boolean, signal: AbortSignal, blocked: () => boolean = saveData, slowest = SLOWEST): Promise<boolean> {
	const { store } = im, steps = Math.ceil(store.chunks / STEP), now = () => performance.now();
	/** Steps that failed: when to try again, and the pause before that. */
	const aside = new Map<number, { at: number; wait: number }>(), open = new Set<number>(), done = new Uint8Array(steps);
	let progress = new AbortController();
	const over = () => signal.aborted || im.closed, wake = () => im.retry();
	let left = steps, last = now(), next = 0, claimAt = 0, flushWait = FIRST, { retries } = im;
	/** All chunks of step `s` are here and right. */
	const here = async (s: number) => {
		for (let c = s * STEP; c < Math.min(store.chunks, (s + 1) * STEP); c++) if (!store.ready(c) && !(await im.recheck(c))) return false;
		return true;
	};
	const work = async (s: number) => {
		let ok = false;
		try {
			ok = await here(s);
			if (!ok && store.writes && !over()) {
				await im.fetchRange(s * STEP, Math.min(store.chunks, (s + 1) * STEP), "low");
				ok = await here(s);
			}
		} catch {
			// The drive gave an error. It can be better later.
		}
		open.delete(s);
		if (over()) return;
		last = now();
		if (ok) {
			done[s] = 1;
			left--;
			aside.delete(s);
		} else {
			const wait = Math.min(LONGEST, (aside.get(s)?.wait ?? FIRST / 2) * 2);
			aside.set(s, { at: now() + wait, wait });
		}
		im.failed = store.writes ? aside.size * STEP : 0;
		progress.abort();
		progress = new AbortController();
	};
	/** The next step that nobody tried, and after them one whose pause is over. */
	const pick = (): number | undefined => {
		while (next < steps && (done[next] || aside.has(next) || open.has(next))) next++;
		return next < steps ? next : [...aside].find(([s, x]) => x.at <= now() && !open.has(s))?.[0];
	};
	signal.addEventListener("abort", wake);
	try {
		while (!store.complete && !over()) {
			if (retries !== im.retries) {
				for (const x of aside.values()) x.at = 0;
				claimAt = 0;
				flushWait = FIRST;
			}
			({ retries } = im);
			if (!store.writes && !open.size && now() >= claimAt) {
				claimAt = now() + FIRST;
				if (await store.claim().catch(() => false)) {
					// The writer read the latest index. Check each of its slots before the final flush.
					done.fill(0);
					aside.clear();
					left = steps;
					next = 0;
					im.failed = 0;
				}
				if (over()) break;
			}
			if (!left) {
				if (await store.finish()) break;
				// A read can discover damage after its step passed, even during the directory sync.
				for (let c = 0; c < store.chunks; c++) {
					const s = Math.floor(c / STEP);
					if (done[s] && !store.ready(c)) {
						done[s] = 0;
						next = Math.min(next, s);
						left++;
					}
				}
				if (left) continue;
				await im.pause(flushWait);
				flushWait = Math.min(LONGEST, flushWait * 2);
				continue;
			}
			// The reads of the guest go first, except when they wait for something that does not come.
			const free = quiet() && now() - im.lastMiss >= 1000 && !(im.waiting && im.stuckMs < 2000);
			if (!free && now() - last < slowest) {
				await im.pause(250);
				continue;
			}
			const s = open.size < OPEN ? pick() : undefined;
			if (s === undefined) {
				const at = Math.min(now() + LONGEST, ...Array.from(aside, ([k, x]) => (open.has(k) || open.size >= OPEN ? Infinity : x.at)));
				await im.pause(Math.max(50, at - now()), progress.signal);
				continue;
			}
			if (blocked() && !(await here(s).catch(() => false))) {
				await im.pause(5000, signal);
				continue;
			}
			open.add(s);
			void work(s);
			await im.pause(HANGS, progress.signal);
			await im.pause(0);
		}
	} finally {
		signal.removeEventListener("abort", wake);
	}
	return store.complete;
}
