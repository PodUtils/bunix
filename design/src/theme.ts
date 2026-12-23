// SPDX-License-Identifier: 0BSD
// Light or dark: the choice of the page (data-theme) wins over the one of the PC.

const query = matchMedia("(prefers-color-scheme: dark)");
export const isDark = (): boolean => { const t = document.documentElement.dataset.theme; return t ? t === "dark" : query.matches; };
/** Calls back when the PC changes it. Gives a function that ends this. */
export function onTheme(f: () => void): () => void {
	query.addEventListener("change", f);
	return () => query.removeEventListener("change", f);
}
export const isStill = (): boolean => document.documentElement.dataset.motion === "0" || matchMedia("(prefers-reduced-motion: reduce)").matches;
