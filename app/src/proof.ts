// SPDX-License-Identifier: 0BSD
// What comes after a start: the guest shows that its release is good, and
// the rest of the image loads. A site with a fault for some minutes must not
// spoil either of them.

import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";
import type { Machine } from "../../mem/src/machine.ts";
import type { Host } from "./host.ts";

/** These say nothing about the release that the machine tries. */
export const NOT_THE_RELEASE: Code[] = ["disk-in-use", "content-offline", "content-missing", "disk-full", "no-memory", "disk-ask", "disk-away", "disk-changed"];
/** The time that a guest has for its first answer (ms). */
export const PROVE = 5 * 60_000;
/** The rest of the image loads after this time at the latest (ms). */
export const REST = 15_000;
const TURNS = 5;

/**
 * The first answer of the guest. It rejects when none came in PROVE ms. The
 * time that the guest waits for the network does not count, and after it the
 * guest has all of its time again.
 */
export async function proofOf<T>(host: Host, m: Machine, answer: Promise<T>): Promise<T> {
	let left = TURNS, last = m.stats?.image?.lastMiss ?? 0, stop = () => {};
	const silent = new Promise<never>((_, no) => {
		stop = host.every(PROVE / TURNS, () => {
			const image = m.stats?.image, miss = image?.lastMiss ?? 0;
			// A replacement worker starts its clock again.
			if (image?.stuckMs || (miss > 0 && miss !== last)) left = TURNS;
			else if (!--left) no(new CodedError("guest-silent", `no answer in ${PROVE} ms`));
			last = miss;
		});
	});
	try {
		return await Promise.race([answer, silent]);
	} finally {
		stop();
	}
}

/**
 * The result loads the rest of the image, once. The caller does it after the
 * start. If that takes longer than REST, it begins all the same: a guest that
 * waits for one bad part must not hold up all others. `here`: the machine is
 * still that of the session.
 */
export function restOf(host: Host, m: Machine, here: () => boolean, log: (line: string) => void): () => Promise<void> {
	let on = false;
	const go = async () => {
		if (on || !here()) return;
		on = true;
		try {
			await m.fetchRest();
			stop();
		} catch (e) {
			on = false;
			log(`the rest of the image: ${faultOf(e).detail}`);
		}
	};
	const stop = host.every(REST, () => (here() ? void go() : stop()));
	return go;
}

/** Rejects when a machine closes: then no operation on it gets an answer. */
export function closing(): PromiseWithResolvers<never> {
	const c = Promise.withResolvers<never>();
	c.promise.catch(() => {});
	return c;
}

/** It resolves when the session does not start any more. */
export const afterStart = (s: EventTarget & { readonly state: string }): Promise<void> => new Promise((go) => {
	const look = () => {
		if (s.state === "starting") return;
		s.removeEventListener("state", look);
		go();
	};
	s.addEventListener("state", look);
	look();
});
