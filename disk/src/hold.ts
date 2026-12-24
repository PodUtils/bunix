// SPDX-License-Identifier: 0BSD
// Changes that wait. A guest that goes on from a save writes a little by
// itself at once, for example its log. Each write makes the save that it came
// from useless, and a new save comes only some seconds later. So the first
// changes wait here until the owner of the disk ends that. A page or a
// browser that ends before has lost nothing: the save is still the newest
// state. A change that waits is not complete, and the guest knows that.

import type { MaybePromise } from "./disk.ts";

/** A guest that writes more than this at its return has work, and does not wait. */
const LITTLE = 2 * 1048576;

export class Hold {
	/** The changes that wait, in their order. Null: none waits. */
	#queue: (() => void)[] | null = null;
	#left = 0;
	#locked = false;

	/** Changes wait now, and none has reached the disk since begin(). */
	get on(): boolean {
		return this.#queue !== null;
	}

	/** A change waits, so the guest has a request in flight and cannot stand still. */
	get waits(): boolean {
		return !!this.#queue?.length;
	}

	/** From now on changes wait, until end(), or until they have more than `bytes`. */
	begin(bytes = LITTLE): void {
		this.#queue ??= [];
		this.#left = bytes;
	}

	/** The changes that wait go to the disk, before any later one. */
	end(): void {
		if (this.#locked) return void (this.#left = -1);
		const all = this.#queue ?? [];
		this.#queue = null;
		for (const run of all) run();
	}

	/** Locked: somebody was told that the save is good. No change passes until that is over. */
	set locked(on: boolean) {
		this.#locked = on;
		if (!on && this.#left < 0) this.end();
	}

	/** Make a change now, or when the wait ends. */
	pass(bytes: number, change: () => MaybePromise<void>): MaybePromise<void> {
		const queue = this.#queue;
		if (!queue) return change();
		const done = new Promise<void>((good) => queue.push(() => good(new Promise((ok) => ok(change())))));
		this.#left -= bytes;
		if (this.#left < 0) this.end();
		return done;
	}
}
