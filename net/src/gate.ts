// SPDX-License-Identifier: 0BSD
// Chromium queues WebSocket openings to one address. Give a freed place to
// the oldest waiter, and remove waiters when their connection goes away.

const MOST = 10;
const waiting = new Set<() => void>();
let open = 0;

export async function opening<T>(start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	signal?.throwIfAborted();
	if (open < MOST) open++;
	else await new Promise<void>((resolve, reject) => {
		const take = () => {
			signal?.removeEventListener("abort", cancel);
			resolve();
		};
		const cancel = () => {
			waiting.delete(take);
			reject(signal?.reason);
		};
		waiting.add(take);
		signal?.addEventListener("abort", cancel, { once: true });
	});
	try {
		signal?.throwIfAborted();
		return await start();
	} finally {
		const next = waiting.values().next().value;
		if (next) { waiting.delete(next); next(); }
		else open--;
	}
}

export const canOpen = (): boolean => open < MOST;
