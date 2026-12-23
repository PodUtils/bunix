// SPDX-License-Identifier: 0BSD
// Keep one timeout while work is pending. A busy connection moves its deadline
// without allocating a timer for each packet.

export class Deadline {
	readonly #ms: number;
	readonly #expire: () => void;
	#until = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(ms: number, expire: () => void) {
		this.#ms = ms;
		this.#expire = expire;
	}

	touch(): void {
		this.#until = Date.now() + this.#ms;
		if (this.#timer === undefined) this.#arm(this.#ms);
	}

	#arm(ms: number): void {
		this.#timer = setTimeout(() => {
			const left = this.#until - Date.now();
			if (left > 0) this.#arm(Math.min(left, this.#ms));
			else {
				this.#timer = undefined;
				this.#expire();
			}
		}, ms);
		(this.#timer as { unref?: () => void }).unref?.();
	}

	clear(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}
}
