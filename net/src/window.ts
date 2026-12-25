// SPDX-License-Identifier: 0BSD
// How many bytes the far end can send to the page before the guest takes
// them. Each connection starts with a small window. A window grows while the
// round trip limits the speed, and all windows share one budget, so the
// memory of the page has a bound for each number of connections.

export interface WindowLimits {
	/** The first window of a connection, in bytes. */
	first: number;
	/** The largest window of a connection. */
	most: number;
	/** All windows together. */
	total: number;
}

/** A small initial window for another connection while credit remains. */
export const LEAST = 16 * 1024;

/** The limits for this machine: a machine with 4 GB or less gets half. */
export function defaultLimits(): WindowLimits {
	const memory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 8;
	const small = memory <= 4;
	return { first: 256 * 1024, most: (small ? 2 : 4) << 20, total: (small ? 8 : 16) << 20 };
}

export class Budget {
	free: number;
	constructor(total: number) {
		this.free = total;
	}
	/** Take up to `want` bytes. */
	take(want: number): number {
		const got = Math.max(0, Math.min(want, this.free));
		this.free -= got;
		return got;
	}
	give(count: number): void {
		this.free += count;
	}
}

export class RecvWindow {
	size: number;
	readonly #limits: WindowLimits;
	readonly #budget: Budget;
	#reserved: number;
	#granted: number;
	#taken = 0;
	#at: number;

	constructor(limits: WindowLimits, budget: Budget, now: number) {
		this.#limits = limits;
		this.#budget = budget;
		// Leave half for small windows when many connections open before any of them read.
		const share = Math.floor((budget.free - limits.total / 2) / 8);
		this.#reserved = budget.take(Math.min(limits.first, Math.max(LEAST, share)));
		this.size = this.#reserved;
		this.#granted = this.size;
		this.#at = now;
	}

	/** The bytes that the far end can still send, or that wait for the guest. */
	get open(): number {
		return this.#granted - this.#taken;
	}

	/** The guest took `count` bytes: the credit to give now, or 0. */
	take(count: number, now: number, rttMs: number): number {
		this.#taken += count;
		const need = Math.max(this.size, this.open);
		if (this.#reserved > need) {
			this.#budget.give(this.#reserved - need);
			this.#reserved = need;
		}
		const due = this.#taken + this.size - this.#granted;
		if (due < this.size >> 2) return 0;
		// A quarter of the window went in less than half a round trip: the far
		// end waits for credit, so a larger window makes the transfer faster.
		if (this.size < this.#limits.most && now - this.#at < rttMs / 2) {
			const more = this.#budget.take(Math.min(this.size, this.#limits.most - this.size));
			this.#reserved += more;
			this.size += more;
		}
		this.#at = now;
		const credit = this.#taken + this.size - this.#granted;
		this.#granted += credit;
		return credit;
	}

	/**
	 * The guest did not read for a long time: go back to the first window. The
	 * budget gets the rest back as the guest takes the bytes sent before.
	 */
	shrink(): void {
		this.size = Math.min(this.size, this.#limits.first);
	}

	close(): void {
		this.#budget.give(this.#reserved);
		this.#reserved = 0;
	}
}
