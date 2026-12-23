// SPDX-License-Identifier: 0BSD
// When to compact. A compaction costs a pause of the guest and disk writes,
// and it gives back the pages that the renderer holds and the guest does not
// use. These are pure functions, so that a test can run them.

const MiB = 1048576;

export interface PolicyOptions {
	/** What a machine on a hidden page does: go on, compacted, or stay on disk until it is needed. */
	whenHidden: "compact" | "suspend" | "nothing";
	/**
	 * Suspend a quiet machine when its page was hidden for this long. A
	 * browser discards hidden pages, and only a suspended machine is then
	 * still there: the snapshot of a machine that runs on is soon stale.
	 * Infinity: never, for a guest that must answer in the background.
	 */
	suspendAfterMs: number;
	/** Also compact while the page is visible and the guest is idle. */
	whenVisible: boolean;
	/** Compact only for at least this many bytes, and this part of what the renderer holds. */
	minGain: number;
	minPart: number;
	/** The guest must be quiet for this long. */
	quietMs: number;
	quietHiddenMs: number;
	/** The shortest time between two compactions. */
	everyMs: number;
	everyHiddenMs: number;
	/** A gain this large is worth a compaction also shortly after the last one. */
	bigGain: number;
}

export const DEFAULT_POLICY: PolicyOptions = {
	whenHidden: "compact",
	suspendAfterMs: 10 * 60_000,
	whenVisible: true,
	minGain: 64 * MiB,
	minPart: 0.25,
	quietMs: 10_000,
	quietHiddenMs: 5_000,
	everyMs: 10 * 60_000,
	everyHiddenMs: 2 * 60_000,
	bigGain: 192 * MiB,
};

export interface PolicyInput {
	now: number;
	hidden: boolean;
	/** Since when the page has been hidden. */
	hiddenSince: number;
	/** Since when the guest has been quiet (Infinity: it is busy now). */
	quietSince: number;
	/** The end of the last compaction or boot. */
	lastAt: number;
	/** Bytes of guest memory that the renderer holds, by estimate. */
	held: number;
	/** Bytes that a compacted machine needs, by estimate. */
	needed: number;
	/** Programs that the host started and that a freeze would cut off. */
	sessions: number;
}

export type Action = "none" | "compact" | "suspend";

export function decide(i: PolicyInput, o: PolicyOptions = DEFAULT_POLICY): Action {
	if (i.sessions > 0) return "none";
	const quiet = i.now - i.quietSince >= (i.hidden ? o.quietHiddenMs : o.quietMs);
	if (!quiet) return "none";
	if (i.hidden && (o.whenHidden === "suspend" || i.now - i.hiddenSince >= o.suspendAfterMs)) return "suspend";
	if (i.hidden ? o.whenHidden === "nothing" : !o.whenVisible) return "none";
	const gain = i.held - i.needed;
	if (gain < o.minGain || gain < i.held * o.minPart) return "none";
	const every = i.hidden ? o.everyHiddenMs : o.everyMs;
	const wait = gain >= o.bigGain ? Math.min(every, 60_000) : every;
	return i.now - i.lastAt >= wait ? "compact" : "none";
}
