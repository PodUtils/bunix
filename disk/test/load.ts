// SPDX-License-Identifier: 0BSD
// An endless sequence of guest requests for the crash tests. It depends only
// on the seed, so the process that checks the disk knows what the browser
// wrote, although it gets only the numbers of the completed flushes.

import type { History } from "./history.ts";
import { random } from "./random.ts";

export interface Request {
	kind: "write" | "discard" | "flush" | "read";
	first: number;
	count: number;
}

export function* load(seed: number, blocks: number): Generator<Request, never> {
	const r = random(seed), pick = (n: number) => Math.floor(r() * n);
	for (;;) {
		const k = r(), max = r() < 0.04 ? 128 : 16, count = 1 + pick(max);
		// Half of the work is in a small part of the disk, as with a journal.
		const range = r() < 0.5 ? Math.max(max, blocks >> 4) : blocks;
		yield { kind: k < 0.7 ? "write" : k < 0.76 ? "discard" : k < 0.86 ? "flush" : "read", first: pick(range - count + 1), count };
	}
}

/** What the checking process knows of one session: it follows the requests as far as necessary. */
export class Follower {
	readonly h: History;
	#gen: Generator<Request, never>;

	constructor(h: History, seed: number) {
		this.h = h;
		this.#gen = load(seed, h.blocks);
	}

	/** Put all changes up to number `op` into the history. */
	to(op: number): void {
		while (this.h.op < op) {
			const q = this.#gen.next().value;
			if (q.kind === "write" || q.kind === "discard") this.h.change(q.first, q.count, q.kind === "discard");
		}
	}
}
