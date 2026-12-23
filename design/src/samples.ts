// SPDX-License-Identifier: 0BSD
// Small pieces of cloth for the page: beside the choices of setup, on the
// line of a program, and above the bar of a machine that runs. They are
// pictures of what the words beside them say, so a screen reader skips them.

import { clothOf, FEATURES, type ClothOf } from "./draft.ts";
import { drawFlat, drawIcon } from "./flat.ts";
import { LOGOS } from "./logos.ts";
import { isDark } from "./theme.ts";

function piece(className: string): HTMLCanvasElement {
	const c = document.createElement("canvas");
	c.className = className;
	c.setAttribute("aria-hidden", "true");
	return c;
}

/** The logo of a system in the colour of the text beside it. Null: this page has none. */
export function logo(system: string): SVGElement | null {
	if (!Object.hasOwn(LOGOS, system)) return null;
	const make = (tag: string, props: Record<string, string>) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, v); return e as SVGElement; };
	const s = make("svg", { viewBox: "0 0 24 24", class: "logo", "aria-hidden": "true" });
	s.append(make("path", { d: LOGOS[system]! }));
	return s;
}

/** A sample of the cloth of a system. */
export function swatch(system: string): HTMLCanvasElement {
	const c = piece("swatch"), cloth = clothOf({ system });
	drawFlat(c, cloth, { cell: 4, dark: isDark(), from: 40, picks: 32, firstEnd: Math.max(0, Math.floor(cloth.ends / 2) - 22 - 8), ends: 44 });
	return c;
}

/** The end of the cloth of one machine: the threads of its programs, and its name. */
export function sample(x: ClothOf): HTMLCanvasElement {
	const c = piece("swatch"), cloth = clothOf(x), last = cloth.parts.find((p) => p.id === "settings")!;
	drawFlat(c, cloth, { cell: 4, dark: isDark(), from: last.from + last.picks - 32, picks: 32, firstEnd: 0, ends: 44 });
	return c;
}

/** The thread of a program. Null: it has none of its own. */
export function band(feature: string): HTMLCanvasElement | null {
	if (!Object.hasOwn(FEATURES, feature)) return null;
	const c = piece("band"), cloth = clothOf({ system: "alpine", features: [feature] }), row = cloth.rows.findIndex((r) => r.feature === feature) + 1;
	drawFlat(c, cloth, { cell: 4, dark: isDark(), from: row, picks: 5, firstEnd: 5, ends: 27 });
	return c;
}

/** The hem with the name of a machine in ones and zeros. */
export function hem(x: ClothOf, into: HTMLCanvasElement = piece("hem")): HTMLCanvasElement {
	const cloth = clothOf(x), { from, picks } = cloth.parts.find((p) => p.id === "settings")!;
	drawFlat(into, cloth, { cell: 8, dark: isDark(), from, picks });
	return into;
}

/** The threads above the bar, as the value of the custom property --hem: the rows of the programs and of the name, seen from the side. */
export function barHem(x: ClothOf): string {
	const c = piece(""), cloth = clothOf(x);
	drawFlat(c, cloth, { cell: 3, dark: isDark(), firstEnd: Math.floor(cloth.ends / 2), ends: 2, turn: true });
	return `url(${c.toDataURL()})`;
}

/** The icon of the tab while this machine runs. */
export function tabIcon(x: ClothOf): string {
	const c = piece("");
	drawIcon(c, clothOf(x), 32, isDark());
	return c.toDataURL();
}
