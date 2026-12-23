// SPDX-License-Identifier: 0BSD
// When to save a machine that runs. A tab can end without a word, and then
// the next visit starts from the last save, but only if the guest did not
// write to its disk after it. So a quiet guest is saved soon, and saved again
// after it has worked, also if only its memory has changed. A limit for the bytes protects the drive of the user.

import type { MachineStats } from "../../mem/src/machine.ts";

/** Times in ms, and bytes. A test can change them. */
export const SAVES = {
	/** Hidden and quiet for this long: save the machine and give its memory back. */
	sleepAfter: 10 * 60_000,
	/** Quiet for this long before a save while Linux goes on. */
	quietHidden: 1000, quietVisible: 4000,
	/** Bytes that saves can write at once, and in each hour after that. A save that is larger than `burst` waits for the full amount. */
	burst: 300e6, hour: 2.5e9,
};
export type SaveTimes = typeof SAVES;

/** `renew`: also go on in a new worker, because that gives much memory back. */
export type Step = "sleep" | "keep" | "renew" | null;

export interface Facts {
	now: number;
	/** 0: the user sees the machine. */
	hiddenSince: number;
	typedAt: number;
	stats: Pick<MachineStats, "sessions" | "quietSince" | "fresh" | "peakUsed" | "needed">;
}

const MiB = 1048576;

export class SavePlan {
	readonly t: SaveTimes;
	/** Bytes that can be written now. */
	#left: number;
	#at = 0;
	#size = 30e6;
	#sleepTry = 0;

	constructor(times: Partial<SaveTimes> = {}) {
		this.t = { ...SAVES, ...times };
		this.#left = this.t.burst;
	}

	next({ now, hiddenSince, typedAt, stats: s }: Facts): Step {
		const { t } = this;
		if (this.#at) this.#left = Math.min(t.burst, this.#left + (now - this.#at) / 3600_000 * t.hour);
		this.#at = now;
		// A guest that works is not stopped.
		if (s.sessions || s.quietSince === null) return null;
		const quiet = now - Math.max(s.quietSince, typedAt);
		if (hiddenSince && now - hiddenSince >= t.sleepAfter && quiet >= Math.min(t.sleepAfter, 5000) && now - this.#sleepTry >= Math.min(t.sleepAfter, 60_000)) {
			this.#sleepTry = now;
			return "sleep";
		}
		const gain = s.peakUsed - s.needed, fat = gain >= 64 * MiB && gain >= s.peakUsed * 0.25;
		if (s.fresh && !fat || quiet < (hiddenSince ? t.quietHidden : t.quietVisible) || this.#left < Math.min(this.#size, t.burst)) return null;
		return fat ? "renew" : "keep";
	}

	/** A save has written `bytes`, or it did not work: then the next try waits as long as after a save of the last size. */
	wrote(bytes: number | null): void {
		if (bytes) this.#size = bytes;
		this.#left -= this.#size;
	}
}
