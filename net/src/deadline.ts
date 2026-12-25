// SPDX-License-Identifier: 0BSD
// Keep one timeout while work is pending. A busy connection moves its deadline
// without allocating a timer for each packet.

export function delay(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish);
	});
}

export class Deadline {
	readonly #ms: number;
	readonly #expire: () => void;
	#until = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(ms: number, expire: () => void) {
		this.#ms = ms;
		this.#expire = expire;
	}

	touch(ms = this.#ms): void {
		const until = Date.now() + ms;
		if (until < this.#until) this.clear();
		this.#until = until;
		if (this.#timer === undefined) this.#arm(ms);
	}

	#arm(ms: number): void {
		const due = Date.now() + ms;
		this.#timer = setTimeout(() => {
			// The timer's delay elapsed even if the wall clock moved back.
			const left = this.#until - Math.max(due, Date.now());
			if (left > 0) this.#arm(Math.min(left, this.#ms));
			else {
				this.#timer = undefined;
				this.#expire();
			}
		}, ms);
		(this.#timer as { unref?: () => void }).unref?.();
	}

	/** The browser resumed before it ran the old timeout. */
	check(): void {
		if (this.#timer !== undefined && Date.now() >= this.#until) {
			this.clear();
			this.#expire();
		}
	}

	clear(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}
}
