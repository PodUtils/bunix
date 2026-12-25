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
	/** Quiet for this long before the guest stands still. The user can type on after a short pause, so `quietVisible` comes after input. With no input since the last save, and before the first one, a short quiet moment is enough. */
	quietFirst: 500, quietHidden: 1000, quietVisible: 4000,
	/** A guest that works all the time after its boot gets its first save after this time. That stops it once for 0.05 to 0.35 s. Later would be quicker for that one command, but a sudden end would lose the programs. */
	firstBusy: 5000,
	/** A guest with work of the user goes on after each save, and is saved this often. */
	keepEvery: 2 * 60_000,
	/** A new worker costs a whole load, so it comes this often at most. A guest that has stood still for `renewStill` gets one if that gives much memory back. */
	renewEvery: 10 * 60_000, renewStill: 10_000,
	/** After a save that did not work. */
	retry: 15_000,
	/** Bytes that saves can write at once, and in each hour after that. */
	burst: 300e6, hour: 1e9,
};
export type SaveTimes = typeof SAVES;

/**
 * park   save it, and let it stand still until something needs it
 * renew  save it, and go on in a new worker, because that gives much memory
 *        back. The next step is then to park it. A guest that stands still is
 *        saved already. The first writes in the new worker wait (disk/src/hold.ts),
 *        so that save stays good until the next one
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
	/** The boot has ended, and the guest has answered. Without it: not yet. */
	readyAt?: number;
	/** `fresh`: the machine stands still already. */
	stats: Pick<VmStats, "sessions" | "networkSince" | "quietSince" | "fresh" | "peakUsed" | "needed" | "jobs">;
}

const MiB = 1048576;

export class SavePlan {
	readonly t: SaveTimes;
	/** Bytes that can be written now. Below 0 after a large save: then the next one waits, but it is never refused for its size. */
	#left: number;
	#at = 0;
	/** Since the start: there is a save, and the guest stood still after one. A guest that goes on makes its save old with its next write, so only the second ends the hurry. */
	#saved = false;
	#stood = false;
	#savedAt = -Infinity;
	#retryAt = -Infinity;
	#sleepTry = -Infinity;
	#renewAt = -Infinity;

	constructor(times: Partial<SaveTimes> = {}) {
		this.t = { ...SAVES, ...times };
		this.#left = this.t.burst;
	}

	/** The guest starts (again). */
	started(): void {
		this.#saved = this.#stood = false;
	}

	next({ now, hiddenSince, typedAt, readyAt, stats: s }: Facts): Step {
		const { t } = this;
		if (this.#at) this.#left = Math.min(t.burst, this.#left + (now - this.#at) / 3600_000 * t.hour);
		this.#at = now;
		// A guest that cannot name its jobs can have one.
		const network = s.networkSince != null;
		const works = network || s.jobs === null || !!s.jobs?.length, long = !!hiddenSince && now - hiddenSince >= t.sleepAfter && !works && now - this.#sleepTry >= Math.min(t.sleepAfter, 60_000);
		const gain = s.peakUsed - s.needed, worth = gain >= 64 * MiB && gain >= s.peakUsed * 0.25 && now - this.#renewAt >= t.renewEvery;
		if (s.fresh) {
			// It costs nothing: the save is there.
			if (long) {
				this.#sleepTry = now;
				return "sleep";
			}
			if (!worth || now - this.#savedAt < t.renewStill || now < this.#retryAt) return null;
			this.#renewAt = now;
			return "renew";
		}
		// A guest that works is not stopped, and the answer about its jobs comes soon.
		const since = s.networkSince ?? s.quietSince;
		// Work keeps it awake, but puts off no first save.
		if (since === null && !s.sessions && !this.#saved && readyAt && now - readyAt >= t.firstBusy && now - typedAt >= t.quietFirst && this.#left >= 0 && now >= this.#retryAt) return "keep";
		if (s.sessions || since === null || (!network && s.jobs === undefined)) return null;
		const quiet = now - Math.max(since, typedAt);
		if (long && quiet >= Math.min(t.sleepAfter, 5000)) {
			this.#sleepTry = now;
			return "sleep";
		}
		if (quiet < (this.#stood && typedAt > this.#savedAt ? hiddenSince ? t.quietHidden : t.quietVisible : t.quietFirst) || this.#left < 0 || now < this.#retryAt) return null;
		if (works) return now - this.#savedAt >= t.keepEvery ? "keep" : null;
		// The first save after a start is the most important one, so nothing comes before it.
		if (!this.#stood || !worth) return "park";
		this.#renewAt = now;
		return "renew";
	}

	/** The save of this step has written `bytes`. Null: it did not work, so wait before the next try. */
	wrote(bytes: number | null, step: Exclude<Step, null> = "park"): void {
		if (bytes === null) {
			this.#retryAt = this.#at + this.t.retry;
			return;
		}
		this.#saved = true;
		this.#stood ||= step === "park";
		this.#savedAt = this.#at;
		this.#left -= bytes;
	}
}
