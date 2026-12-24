// SPDX-License-Identifier: 0BSD
// Fills the chunk store of an image while no machine uses it. The store
// takes one chunk after the other, each with its hash. A visit that was cut
// goes on with what is missing, and first it compares what is there: after a
// power cut an entry can be there without its bytes, and the store counts as
// complete only when each chunk was compared.

import { CodedError } from "../../../mem/src/codes.ts";
import type { CachedImage } from "../../../mem/src/image.ts";

/** Pieces on their way at the same time: the way to a server is long for some users. */
const AHEAD = 6;

export interface FillOptions {
	/** Bytes of one piece of the site. */
	piece: number;
	/** Something was added or compared. */
	on: () => void;
	/**
	 * Get only the first bytes of the image, and its last piece: at each start
	 * udev looks at the end of a disk to learn what is on it. The machine gets
	 * the others.
	 */
	first?: number;
	/** Why the last piece did not come, or null. */
	why: () => unknown;
}

/** It resolves when the image is complete, or when its first bytes are here. */
export async function fill(im: CachedImage, { piece, first, on, why }: FillOptions): Promise<void> {
	const { store } = im, unit = piece / store.length(0);
	// Another machine with the same image runs in another tab and fills the store itself. What is missing comes at its first use.
	if (!store.writes) return;
	const end = first === undefined ? store.chunks : Math.min(store.chunks, Math.ceil(first / store.length(0))), last = Math.floor((store.chunks - 1) / unit) * unit;
	const todo = Array.from({ length: Math.ceil(end / unit) }, (_, i) => i * unit);
	if (last >= end) todo.push(last);
	let bad: unknown = null;
	const lane = async () => {
		while (!bad && todo.length) {
			const from = todo.shift()!, to = Math.min(store.chunks, from + unit);
			// A chunk with wrong bytes leaves the store here, and comes again.
			for (let c = from; c < to; c++) await im.recheck(c);
			const missing = () => Array.from({ length: to - from }, (_, i) => from + i).filter((c) => !store.ready(c));
			if (missing().length) await im.fetchRange(from, to);
			on();
			const left = missing();
			if (!left.length) continue;
			// A chunk that is only in RAM has come, and the store had no room for it. Any other one did not come, or came with wrong bytes.
			if (left.some((c) => im.ram.get(c))) bad ??= new CodedError("disk-full", `chunks from ${from} did not fit`);
			else bad ??= im.stats().refused ? new CodedError("content-damaged", `chunks from ${from}`) : why() ?? new CodedError("content-offline", `chunks from ${from} did not come`);
		}
	};
	await Promise.all(Array.from({ length: AHEAD }, lane));
	if (bad) throw bad;
	if (first !== undefined && !store.complete) return void await store.finish();
	// Also the names of its files must survive a power cut: only then it counts as complete.
	await store.finish(true);
}
