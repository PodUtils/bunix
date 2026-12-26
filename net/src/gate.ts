// SPDX-License-Identifier: 0BSD
// WebSockets that open at the same time, in the whole page. Chromium opens
// one at a time to one address, and holds a new one back while many others
// are not open yet: with 12 at once the last one waits 0.1 s, with 16 it
// waits 2 s, with 20 it waits 4 s. So each transport asks here first.

const MOST = 10;
const waiting: (() => void)[] = [];
let open = 0;

/** Run `start`, which opens one socket, when there is room. The place is free again when it settles. */
export async function opening<T>(start: () => Promise<T>): Promise<T> {
	if (open < MOST) open++;
	// The place of one that ends goes to this one, and not to one that comes in between.
	else await new Promise<void>((resolve) => waiting.push(resolve));
	try {
		return await start();
	} finally {
		const next = waiting.shift();
		if (next) next();
		else open--;
	}
}

/** Whether a socket that opens now would not wait. */
export const canOpen = (): boolean => open < MOST;
