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
export type AllowsSave = (step: NonNullable<Step>) => boolean;

export interface Facts {
	now: number;
	/** 0: the user sees the machine. */
	hiddenSince: number;
	/** The last input of the user. */
	typedAt: number;
	/** The page has input that its last save did not cover. */
	pendingInput?: boolean;
	/** The last save covered this input, but its disk has since changed. */
	staleInput?: boolean;
	/** The disk changed after a restore and before the first replacement save. */
	staleReturn?: boolean;
	/** The frame count stayed still throughout a quiet observation interval. */
	linkQuiet?: boolean;
	/** `fresh`: the machine stands still already. */
	stats: Pick<VmStats, "sessions" | "networkSince" | "quietSince" | "fresh" | "peakUsed" | "needed" | "jobs">;
}

const MiB = 1048576;

export class SavePlan {
	readonly t: SaveTimes;
	/** Bytes that can be written now. Below 0 after a large save: then the next one waits, but it is never refused for its size. */
	#left: number;
	#at = 0;
	#firstAt: number | undefined;
	/** Pending input observed while a page program still held its pipes. */
	#sessionInput = 0;
	#probedInput = 0;
	#checkStale = false;
	#parkSoon = true;
	#savedAt = -Infinity;
	#retryAt = -Infinity;
	#sleepTry = -Infinity;
	#renewAt = -Infinity;

	constructor(times: Partial<SaveTimes> = {}) {
		this.t = { ...SAVES, ...times };
		this.#left = this.t.burst;
	}

	next({ now, hiddenSince, typedAt, pendingInput, staleInput = false, staleReturn = false, linkQuiet, stats: s }: Facts, allows: AllowsSave = () => true): Step {
		const { t } = this;
		if (this.#at) this.#left = Math.min(t.burst, this.#left + (now - this.#at) / 3600_000 * t.hour);
		this.#at = now;
		this.#firstAt ??= now;
		// A guest that cannot name its jobs can have one.
		const quietFor = hiddenSince ? t.quietHidden : this.#parkSoon ? t.quietFirst : t.quietVisible;
		// A short CPU burst restarts the idle sample. The job check still protects a running program.
		const quietLink = linkQuiet ?? (s.networkSince == null);
		const idle = quietLink && s.quietSince != null && now - s.quietSince >= t.quietFirst && s.jobs?.length === 0
			&& now - typedAt >= quietFor && (this.#parkSoon || now - this.#savedAt >= quietFor || now - s.quietSince >= quietFor);
		const network = !quietLink || s.networkSince != null && !idle;
		const works = network || s.jobs === null || !!s.jobs?.length, long = !!hiddenSince && now - hiddenSince >= t.sleepAfter && !works &&
			now - this.#sleepTry >= Math.min(t.sleepAfter, 60_000) && allows("sleep");
		if (s.fresh) {
			// It costs nothing: the save is there.
			if (!long) return null;
			this.#sleepTry = now;
			return "sleep";
		}
		// A guest that works is not stopped, and the answer about its jobs comes soon.
		const since = network ? s.networkSince ?? s.quietSince : s.quietSince;
		const pending = pendingInput ?? (typedAt > 0 && typedAt > this.#savedAt);
		if (s.sessions) {
			if (pending) this.#sessionInput = typedAt;
			return null;
		}
		// A command can finish while background work keeps the quiet timer at zero.
		const inputDue = pending && now - typedAt >= t.quietVisible;
		// The first idle sample can precede the job list. Park checks the live guest.
		const wokeBusy = !this.#parkSoon && s.quietSince == null;
		const canAsk = typedAt === this.#sessionInput || s.jobs === undefined && (wokeBusy || this.#parkSoon && s.quietSince != null);
		const early = pending && !inputDue && typedAt !== this.#probedInput && canAsk && quietLink;
		const room = this.#left >= 0 && now >= this.#retryAt;
		const stale = staleInput && this.#checkStale && now - this.#savedAt >= t.quietFirst;
		// A wake invalidated the parked copy. Save even when the guest now has work.
		if ((staleReturn || stale && !this.#parkSoon) && now - typedAt >= t.quietFirst && room && allows("keep")) return "keep";
		if ((early || stale && quietLink) && now - typedAt >= t.quietFirst && s.jobs !== null && !s.jobs?.length &&
			room && allows("park")) {
			this.#probedInput = typedAt;
			this.#checkStale = false;
			return "park";
		}
		// CPU bursts can restart the quiet interval before every page sample.
		const periodic = this.periodicDue(typedAt);
		const due = () => (inputDue || periodic) && room && allows("keep") ? "keep" : null;
		if (since === null) return due();
		const quiet = now - Math.max(since, typedAt);
		// In a stable quiet interval, wait for the first job list.
		if (!network && s.jobs === undefined) return (inputDue || quiet < quietFor) ? due() : null;
		if (long && quiet >= Math.min(t.sleepAfter, 5000)) {
			this.#sleepTry = now;
			return "sleep";
		}
		if (!room) return null;
		if (!idle && quiet < quietFor) return due();
		const keep = (inputDue || now - this.#savedAt >= t.keepEvery) && allows("keep") ? "keep" : null;
		if (works) return keep;
		const park = allows("park");
		// A new worker can write to disk before the next park. Keep the input save current.
		if ((this.#parkSoon || pending) && park) return "park";
		const gain = s.peakUsed - s.needed;
		if (gain >= 64 * MiB && gain >= s.peakUsed * 0.25 && now - this.#renewAt >= t.renewEvery && allows("renew")) {
			this.#renewAt = now;
			return "renew";
		}
		return park ? "park" : keep;
	}

	/** The last timer sample reached the running checkpoint deadline. */
	periodicDue(typedAt: number): boolean {
		return this.#firstAt !== undefined && this.#at - Math.max(this.#firstAt, this.#savedAt) >= this.t.keepEvery &&
			this.#at - typedAt >= this.t.quietVisible;
	}

	/** A save has written `bytes`. Null: it did not work, so wait before the next try. */
	wrote(bytes: number | null, step: Exclude<Step, null> = "park"): void {
		if (bytes === null) {
			this.#retryAt = this.#at + this.t.retry;
			return;
		}
		this.#parkSoon = step === "keep" || step === "renew";
		this.#checkStale = true;
		this.#savedAt = this.#at;
		this.#left -= bytes;
	}
}
