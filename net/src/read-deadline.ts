// SPDX-License-Identifier: 0BSD
/** Start this deadline only when data waits for receive credit. */
const READ_MS = 300_000;

export class ReadDeadline {
	readonly #due = Date.now() + READ_MS;
	readonly #expire: () => void;
	readonly #timer: ReturnType<typeof setTimeout>;

	constructor(expire: () => void) {
		this.#expire = expire;
		this.#timer = setTimeout(expire, READ_MS);
		(this.#timer as { unref?: () => void }).unref?.();
	}

	/** The page can wake before the browser runs delayed timers. */
	check(): void {
		if (Date.now() >= this.#due) this.#expire();
	}

	cancel(): void {
		clearTimeout(this.#timer);
	}
}
