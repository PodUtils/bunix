// SPDX-License-Identifier: 0BSD
// Does a piece of work until it is done. A line that is away and a server
// that does not answer pass by themselves, so nobody is asked. Other faults
// are tried again, and then the user decides.

import { faultOf, type Code, type Fault } from "../../../mem/src/codes.ts";

export type Answer = "again" | "skip";
export interface Asks {
	/** The work goes on by itself later. Null: it goes on now. */
	waits(why: Fault | null): void;
	/**
	 * The user must decide. `without`: what the work can go on without: a
	 * feature, or "settings". `steps`: what the guest refused. `tested`: the
	 * feature is installed, and only its test failed.
	 */
	ask(why: Fault & { steps?: string[]; tested?: boolean }, without: string | null): Promise<Answer>;
	log(line: string): void;
}

export interface Patience {
	view: Asks;
	stop: AbortSignal;
	/** Resolves when the line may be back: after the event "online", or after `ms`. */
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
	/** For the log. */
	what: string;
	/** The work is a test of something that is installed. */
	tested?: boolean;
}

/** Faults that pass without the user: the line, or a server. */
export const PASSES: Code[] = ["content-offline", "content-missing", "content-damaged"];
/** A server that answers, and says each time that it does not have the file or sends wrong bytes: after this many times the user must know. */
const WAITS = 8;
/** Times that a piece of work is tried before the user is asked. */
const TRIES = 3;

/** Null: the user goes on without it (`without`). It rejects only when `stop` is aborted. */
export async function patiently<T>({ view, stop, pause, what, tested }: Patience, fn: () => Promise<T>, without: string | null): Promise<T | null> {
	for (let tries = 1, waits = 0; ; ) {
		try {
			const r = await fn();
			// It ended well, but the work was stopped in the meantime.
			stop.throwIfAborted();
			view.waits(null);
			return r;
		} catch (e) {
			stop.throwIfAborted();
			const f = faultOf(e);
			view.log(`setup: ${what}${without ? ` ${without}` : ""}: ${f.code}: ${f.detail}`);
			if (PASSES.includes(f.code) && (f.code === "content-offline" || waits < WAITS)) {
				view.waits(f);
				await pause(Math.min(60_000, 2000 * 2 ** waits++), stop);
				continue;
			}
			// A full drive does not get better by itself.
			if (f.code !== "disk-full" && !PASSES.includes(f.code) && tries++ < TRIES) {
				await pause(1000, stop);
				continue;
			}
			view.waits(null);
			if (await view.ask({ ...f, steps: (e as { steps?: string[] }).steps, tested }, without) === "skip" && without) return null;
			tries = 1;
			waits = 0;
		}
	}
}

/** `work`, but a stop ends the wait for it. What it still does harms nobody. */
export function untilStop<T>(stop: AbortSignal, work: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const no = () => reject(stop.reason as Error);
		if (stop.aborted) no();
		stop.addEventListener("abort", no, { once: true });
		work.then(resolve, reject).finally(() => stop.removeEventListener("abort", no));
	});
}
