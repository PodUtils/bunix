// SPDX-License-Identifier: 0BSD
// WebSockets that open at the same time, in the whole page. Chromium opens
// one at a time to one address, and holds a new one back while many others
// are not open yet: with 12 at once the last one waits 0.1 s, with 16 it
// waits 2 s, with 20 it waits 4 s. So each transport asks here first.

const MOST = 10;
const waiting = new Set<() => void>();
let open = 0;

/** Run `start`, which opens one socket, when there is room. The place is free again when it settles. */
export async function opening<T>(start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	signal?.throwIfAborted();
	if (open < MOST) open++;
	else await new Promise<void>((resolve, reject) => {
		const cancel = () => {
			waiting.delete(admit);
			reject(signal?.reason);
		};
		const admit = () => {
			waiting.delete(admit);
			signal?.removeEventListener("abort", cancel);
			resolve();
		};
		waiting.add(admit);
		signal?.addEventListener("abort", cancel, { once: true });
	});
	try {
		signal?.throwIfAborted();
		return await start();
	} finally {
		const next = waiting.values().next().value;
		if (next) next();
		else open--;
	}
}

/** End the retry delay when the connection closes. */
export function retryAfter(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise(resolve => {
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish, { once: true });
	});
}

/** Whether a socket that opens now would not wait. */
export const canOpen = (): boolean => open < MOST;
