// SPDX-License-Identifier: 0BSD
/** A first visit may see the picture before the worker controls the page. */
export function keepEarly(url: string): void {
	const sw = typeof navigator !== "undefined" && navigator.serviceWorker;
	if (!sw || sw.controller || !/\/p\/[0-9a-f]+\/scene\//.test(url)) return;
	void sw.ready.then(r => r.active?.postMessage({ scene: url })).catch(() => {});
}
