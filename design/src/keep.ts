// SPDX-License-Identifier: 0BSD
/** Twice the pixels only where the picture is large: beside the text. Above it (narrow windows) one picture point is less than one of the screen at most. */
export const SHARP = "(min-resolution: 1.1dppx) and (min-width: 60rem)";

/** A first visit may see the picture before the worker controls the page. */
export function keepEarly(url: string): void {
	const sw = typeof navigator !== "undefined" && navigator.serviceWorker;
	if (!sw || sw.controller || !/\/p\/[0-9a-f]+\/scene\//.test(url)) return;
	void sw.ready.then(r => r.active?.postMessage({ scene: url })).catch(() => {});
}
