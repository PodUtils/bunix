// SPDX-License-Identifier: 0BSD
// What the controller of a machine (session.ts) needs of its surroundings.
// The page is one of them. A test in Node, a native window or a phone gives
// others, and the controller is the same.

import { documentView, type View } from "../../mem/src/machine.ts";

export interface Host {
	view: View;
	makeWorker(url: URL, name: string): Worker;
	now(): number;
	/** Call `fn` again and again. The result ends that. */
	every(ms: number, fn: () => void): () => void;
}

export const pageHost = (): Host => ({
	view: documentView(),
	makeWorker: (url, name) => new Worker(url, { type: "module", name }),
	now: () => Date.now(),
	every(ms, fn) {
		const t = setInterval(fn, ms);
		return () => clearInterval(t);
	},
});
