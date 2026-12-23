// SPDX-License-Identifier: 0BSD
// Two small pictures: a desktop and a terminal. They are drawings, not
// screenshots, and they take their colours from the page. A screen reader
// does not hear of them, because the words beside them say the same.

import { svg } from "./dom.ts";

const box = (x: number, y: number, w: number, hgt: number, c: string, r = 2) => svg("rect", { x, y, width: w, height: hgt, rx: r, class: c });
const line = (x: number, y: number, w: number, c = "p-soft") => box(x, y, w, 3, c, 1.5);
const frame = (...inside: SVGElement[]): SVGElement => svg("svg", { viewBox: "0 0 160 96", class: "picture", "aria-hidden": "true" }, box(0.5, 0.5, 159, 95, "p-back", 6), ...inside);

export const desktopPicture = (): SVGElement => frame(
	// Two windows and a bar at the bottom.
	box(14, 12, 78, 52, "p-window", 3), box(14, 12, 78, 9, "p-go", 3), line(20, 28, 50), line(20, 35, 62), line(20, 42, 44), line(20, 49, 56),
	box(76, 26, 70, 46, "p-window", 3), box(76, 26, 70, 9, "p-title", 3), box(82, 41, 24, 24, "p-go-soft", 2), line(111, 43, 28), line(111, 50, 22), line(111, 57, 26),
	box(0.5, 82, 159, 13.5, "p-bar", 4), box(6, 85.5, 7, 7, "p-go", 1.5), box(18, 85.5, 22, 7, "p-title", 1.5), box(44, 85.5, 22, 7, "p-title", 1.5), line(140, 87.5, 13),
);

export const terminalPicture = (): SVGElement => frame(
	box(10, 10, 140, 76, "p-screen", 4),
	box(18, 20, 14, 3, "p-go", 1.5), line(36, 20, 40, "p-light"), line(18, 29, 82, "p-dim"), line(18, 36, 66, "p-dim"), line(18, 43, 90, "p-dim"),
	box(18, 54, 14, 3, "p-go", 1.5), line(36, 54, 26, "p-light"), box(66, 51, 5, 9, "p-light", 0.5),
);
