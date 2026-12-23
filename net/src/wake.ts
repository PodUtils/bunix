// SPDX-License-Identifier: 0BSD
// Finds out that the host slept or changed its network. A dead TCP connection
// gives no event for minutes after a sleep, so the transport must ask.

/** Call `woke` after a sleep, a change of network or a return to the tab. */
export function watchWake(woke: () => void, everyMs = 4000): () => void {
	let last = Date.now();
	const timer = setInterval(() => {
		const now = Date.now();
		// The timer is late by more than one period: the host slept, or the
		// browser slowed the tab. A check of the link costs one small message.
		if (now - last > 2 * everyMs) woke();
		last = now;
	}, everyMs);
	(timer as { unref?: () => void }).unref?.();
	const scope = globalThis as unknown as EventTarget & { document?: EventTarget & { visibilityState: string } };
	const shown = () => { if (scope.document?.visibilityState === "visible") woke(); };
	scope.addEventListener?.("online", woke);
	scope.document?.addEventListener("visibilitychange", shown);
	scope.document?.addEventListener("resume", woke);
	return () => {
		clearInterval(timer);
		scope.removeEventListener?.("online", woke);
		scope.document?.removeEventListener("visibilitychange", shown);
		scope.document?.removeEventListener("resume", woke);
	};
}
