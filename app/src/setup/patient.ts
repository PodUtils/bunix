// SPDX-License-Identifier: 0BSD
// Does a piece of work until it is done. A line that is away and a server
// that does not answer pass by themselves, so nobody is asked. Other faults
// are tried again, and then the user decides.

import { faultOf, type Code, type Fault } from "../../../mem/src/codes.ts";

export type Answer = "again" | "skip";
/** What the guest says about its refusal (Refusal in guest.ts). */
export interface Refused {
	inLinux?: boolean;
	steps?: string[];
	needed?: string[];
}
export interface Asks {
	/** The work goes on by itself later. Null: it goes on now. */
	waits(why: Fault | null): void;
	/** `without` names an optional feature or the settings. */
	ask(why: Fault & Refused & { tested?: boolean }, without: string | null, operation?: string): Promise<Answer>;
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
export const PASSES: Code[] = ["content-offline", "content-missing"];
/** A server that answers, and says each time that it does not have the file or sends wrong bytes: after this many times the user must know. */
const WAITS = 8, TRIES = 3;

/** Null: the user goes on without it (`optional`, which can depend on the fault). It rejects only when `stop` is aborted. */
export async function patiently<T>({ view, stop, pause, what, tested }: Patience, fn: () => Promise<T>, optional: string | null | ((e: unknown) => string | null)): Promise<T | null> {
	for (let tries = 1, waits = 0; ; ) {
		stop.throwIfAborted();
		try {
			const r = await fn();
			stop.throwIfAborted();
			view.waits(null);
			return r;
		} catch (e) {
			stop.throwIfAborted();
			const f = faultOf(e), without = typeof optional === "function" ? optional(e) : optional;
			view.log(`setup: ${what}${without ? ` ${without}` : ""}: ${f.code}: ${f.detail}`);
			// Another tab that sets up Linux too loads the same files. It ends, or this tab gets its turn.
			const shared = f.code === "disk-in-use" && what === "loading";
			// One part does not come, and the browser has a line. Setup can go on without it, so the user hears of it.
			const alone = typeof optional === "function" && !!without && navigator.onLine !== false;
			if (shared || PASSES.includes(f.code) && (f.code === "content-offline" && !alone || waits < WAITS)) {
				view.waits(f);
				await pause(Math.min(60_000, 2000 * 2 ** waits++), stop);
				continue;
			}
			const { steps, needed, inLinux } = e as Refused;
			// A full drive does not get better by itself, and a program that others need stays needed.
			if (f.code !== "content-damaged" && f.code !== "disk-full" && !needed?.length && !PASSES.includes(f.code) && tries++ < TRIES) {
				await pause(1000, stop);
				continue;
			}
			view.waits(null);
			if (await view.ask({ ...f, steps, needed, inLinux, tested }, without, what) === "skip" && without) return null;
			tries = 1;
			waits = 0;
		}
	}
}

/** A stop ends the wait. The work may still finish in its owner. */
export function untilStop<T>(stop: AbortSignal, work: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const no = () => reject(stop.reason as Error);
		if (stop.aborted) no();
		else stop.addEventListener("abort", no, { once: true });
		work.then(resolve, reject).finally(() => stop.removeEventListener("abort", no));
	});
}
