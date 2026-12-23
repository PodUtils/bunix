// SPDX-License-Identifier: 0BSD
// Retry a piece of work when the line or a server goes away. Other faults
// need the user's decision after a few tries.

import { faultOf, type Code, type Fault } from "../../../mem/src/codes.ts";

export type Answer = "again" | "skip";
export interface Asks {
	waits(why: Fault | null): void;
	/** `without` names an optional feature or the settings. */
	ask(why: Fault & { steps?: string[]; tested?: boolean }, without: string | null, operation?: string): Promise<Answer>;
	log(line: string): void;
}

export interface Patience {
	view: Asks;
	stop: AbortSignal;
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
	what: string;
	tested?: boolean;
}

export const PASSES: Code[] = ["content-offline", "content-missing", "content-damaged"];
const WAITS = 8, TRIES = 3;

export async function patiently<T>({ view, stop, pause, what, tested }: Patience, fn: () => Promise<T>, without: string | null): Promise<T | null> {
	for (let tries = 1, waits = 0; ; ) {
		stop.throwIfAborted();
		try {
			const r = await fn();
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
			if (f.code !== "disk-full" && !PASSES.includes(f.code) && tries++ < TRIES) {
				await pause(1000, stop);
				continue;
			}
			view.waits(null);
			if (await view.ask({ ...f, steps: (e as { steps?: string[] }).steps, tested }, without, what) === "skip" && without) return null;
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
