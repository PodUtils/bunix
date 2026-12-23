// SPDX-License-Identifier: 0BSD
// Small pieces of the look for the page: the logo of a system, and a real
// picture of what it looks like. They stand beside words that say the same,
// so a screen reader skips them.

import { LOGOS } from "./logos.ts";

/** The systems that have a picture: shots/shot-SYSTEM-light.webp and -dark.webp, 420x200, cut from a real run. */
const SHOTS = ["debian"];

/** The logo of a system in the colour of the text beside it. Null: this page has none. */
export function logo(system: string): SVGElement | null {
	if (!Object.hasOwn(LOGOS, system)) return null;
	const make = (tag: string, props: Record<string, string>) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, v); return e as SVGElement; };
	const s = make("svg", { viewBox: "0 0 24 24", class: "logo", "aria-hidden": "true" });
	s.append(make("path", { d: LOGOS[system]! }));
	return s;
}

/** The pictures for a list of systems. Null when one of them has none: a list has pictures for all, or for nobody. */
export function shots(systems: string[]): ((system: string) => HTMLPictureElement) | null {
	if (!systems.every((s) => SHOTS.includes(s))) return null;
	return (system) => {
		const p = document.createElement("picture"), dark = document.createElement("source"), light = document.createElement("img"), set = document.documentElement.dataset.theme;
		const at = (theme: string) => new URL(`shot-${system}-${theme}.webp`, import.meta.url).href;
		dark.media = "(prefers-color-scheme: dark)";
		dark.srcset = at("dark");
		light.src = at(set ?? "light");
		light.alt = "";
		light.width = 420;
		light.height = 200;
		p.className = "shot";
		p.append(...(set ? [] : [dark]), light);
		return p;
	};
}
