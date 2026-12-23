// SPDX-License-Identifier: 0BSD
// When to save a machine that runs. A tab can end without a word, and then
// the next visit goes on from the last save, but only if the guest did not
// write to its disk after it. So a guest that has nothing to do is saved soon
// and then stands still (Machine.park) until something needs it: the save
// stays good for all that time. A limit for the bytes protects the drive of
// the user.

import type { VmStats } from "./vm-config.ts";

/** Times in ms, and bytes. A test can change them. */
export const SAVES = {
	/** Hidden for this long: give the memory back too. */
	sleepAfter: 10 * 60_000,
	/** Quiet for this long before the guest stands still. The first save after a start is the most important one. */
	quietFirst: 500, quietHidden: 1000, quietVisible: 4000,
	/** A guest with work of the user goes on after each save, and is saved this often. */
	keepEvery: 2 * 60_000,
	/** A new worker costs a whole load, so it comes this often at most. */
	renewEvery: 10 * 60_000,
	/** After a save that did not work. */
	retry: 15_000,
	/** Bytes that saves can write at once, and in each hour after that. */
	burst: 300e6, hour: 1e9,
};
export type SaveTimes = typeof SAVES;

/**
 * park   save it, and let it stand still until something needs it
 * renew  save it, and go on in a new worker, because that gives much memory
 *        back. The next step is then to park it
 * keep   save it, and let it go on: it has work of the user, or it is an old
 *        guest that cannot say it
 * sleep  save it, and give all its memory back
 */
export type Step = "park" | "renew" | "keep" | "sleep" | null;

export interface Facts {
	now: number;
	/** 0: the user sees the machine. */
	hiddenSince: number;
	/** The last input of the user. */
	typedAt: number;
	/** `fresh`: the machine stands still already. */
	stats: Pick<VmStats, "sessions" | "networkSince" | "quietSince" | "fresh" | "peakUsed" | "needed" | "jobs">;
}

const MiB = 1048576;

export class SavePlan {
	readonly t: SaveTimes;
	/** Bytes that can be written now. Below 0 after a large save: then the next one waits, but it is never refused for its size. */
	#left: number;
	#at = 0;
	#saved = false;
	#savedAt = -Infinity;
	#retryAt = -Infinity;
	#sleepTry = -Infinity;
	#renewAt = -Infinity;

	constructor(times: Partial<SaveTimes> = {}) {
		this.t = { ...SAVES, ...times };
		this.#left = this.t.burst;
	}

	next({ now, hiddenSince, typedAt, stats: s }: Facts): Step {
		const { t } = this;
		if (this.#at) this.#left = Math.min(t.burst, this.#left + (now - this.#at) / 3600_000 * t.hour);
		this.#at = now;
		// A guest that cannot name its jobs can have one.
		const network = s.networkSince != null;
		const works = network || s.jobs === null || !!s.jobs?.length, long = !!hiddenSince && now - hiddenSince >= t.sleepAfter && !works && now - this.#sleepTry >= Math.min(t.sleepAfter, 60_000);
		if (s.fresh) {
			// It costs nothing: the save is there.
			if (!long) return null;
			this.#sleepTry = now;
			return "sleep";
		}
		// A guest that works is not stopped, and the answer about its jobs comes soon.
		const since = s.networkSince ?? s.quietSince;
		if (s.sessions) return null;
		// A command can finish while background work keeps the quiet timer at zero.
		const inputDue = typedAt > 0 && typedAt > this.#savedAt && now - typedAt >= t.quietVisible;
		if (since === null || (!network && s.jobs === undefined)) {
			// A running job can keep both activity samples busy between checkpoints.
			const periodic = since === null && this.#saved && now - this.#savedAt >= t.keepEvery && now - typedAt >= t.quietVisible;
			return (inputDue || periodic) && this.#left >= 0 && now >= this.#retryAt ? "keep" : null;
		}
		const quiet = now - Math.max(since, typedAt);
		if (long && quiet >= Math.min(t.sleepAfter, 5000)) {
			this.#sleepTry = now;
			return "sleep";
		}
		if (quiet < (hiddenSince ? t.quietHidden : this.#saved ? t.quietVisible : t.quietFirst) || this.#left < 0 || now < this.#retryAt) return null;
		if (works) return inputDue || now - this.#savedAt >= t.keepEvery ? "keep" : null;
		const gain = s.peakUsed - s.needed;
		// The first save after a start is the most important one, so nothing comes before it.
		if (!this.#saved || gain < 64 * MiB || gain < s.peakUsed * 0.25 || now - this.#renewAt < t.renewEvery) return "park";
		this.#renewAt = now;
		return "renew";
	}

	/** A save has written `bytes`. Null: it did not work, so wait before the next try. */
	wrote(bytes: number | null): void {
		if (bytes === null) {
			this.#retryAt = this.#at + this.t.retry;
			return;
		}
		this.#saved = true;
		this.#savedAt = this.#at;
		this.#left -= bytes;
	}
}
