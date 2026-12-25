// SPDX-License-Identifier: 0BSD
// Recheck sockets when the browser reports a change. A quiet page needs no clock.

export function watchWake(woke: () => void): () => void {
	const scope = globalThis as unknown as EventTarget & { document?: EventTarget & { visibilityState: string } };
	const shown = () => { if (scope.document?.visibilityState === "visible") woke(); };
	scope.addEventListener?.("online", woke);
	scope.addEventListener?.("pageshow", woke);
	scope.document?.addEventListener("visibilitychange", shown);
	scope.document?.addEventListener("resume", woke);
	return () => {
		scope.removeEventListener?.("online", woke);
		scope.removeEventListener?.("pageshow", woke);
		scope.document?.removeEventListener("visibilitychange", shown);
		scope.document?.removeEventListener("resume", woke);
	};
}
