// SPDX-License-Identifier: 0BSD
const PREFIX = "bunix-window-lifetime ";

export function validLifetime(id: unknown): id is string {
	return typeof id === "string" && id.length === 36 &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
}

/** A page-death notification. This unique lock grants no access to a machine. */
export class PageLifetime {
	readonly ready: Promise<string>;
	#free = Promise.withResolvers<void>();
	constructor(locks: LockManager = navigator.locks) {
		const id = crypto.randomUUID(), held = Promise.withResolvers<string>();
		this.ready = held.promise;
		void locks.request(PREFIX + id, async () => {
			held.resolve(id);
			await this.#free.promise;
		}).catch(held.reject);
		void this.ready.catch(() => {});
	}
	close(): void { this.#free.resolve(); }
}

export async function waitForDeparture(id: string, signal: AbortSignal, locks: LockManager = navigator.locks): Promise<void> {
	if (!validLifetime(id)) throw new TypeError("invalid window lifetime");
	await locks.request(PREFIX + id, { mode: "shared", signal }, () => {});
	signal.throwIfAborted();
}
