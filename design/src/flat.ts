// SPDX-License-Identifier: 0BSD
// A flat picture of a cloth on a 2D canvas: each crossing is one cell. For
// the samples in setup, the hem above the bar, the icon, and for a browser
// without WebGL.

import { DYES, iconOf, over, type Cloth, type Dye } from "./draft.ts";

export interface Cut {
	/** Pixels of a crossing. */
	cell?: number;
	dark?: boolean;
	/** The rows and the ends to show. */
	from?: number;
	picks?: number;
	firstEnd?: number;
	ends?: number;
	/** The rows go from left to right. */
	turn?: boolean;
	/** How round the threads look, 0 to 1. */
	relief?: number;
}
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];

/** The thread on top is round, and it goes down where it dives under the next one. */
export function drawFlat(canvas: HTMLCanvasElement, cloth: Cloth, { cell = 4, dark = false, from = 0, picks = cloth.picks - from, firstEnd = 0, ends = cloth.ends - firstEnd, turn = false, relief = 1 }: Cut = {}): void {
	const w = (turn ? picks : ends) * cell, hgt = (turn ? ends : picks) * cell, g = canvas.getContext("2d", { willReadFrequently: true });
	if (!g) return;
	const im = new ImageData(w, hgt), dye = Object.fromEntries(Object.entries(DYES).map(([k, v]) => [k, rgb(v[dark ? 1 : 0])])) as Record<Dye, [number, number, number]>;
	const top = (e: number, p: number) => { const q = Math.max(0, Math.min(cloth.picks - 1, p)); return over(cloth.rows[q]!.weave, Math.max(0, Math.min(cloth.ends - 1, e)), q); };
	canvas.width = w;
	canvas.height = hgt;
	for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
		const [pp, ee] = turn ? [x, y] : [y, x], p = from + Math.floor(pp / cell), e = firstEnd + Math.floor(ee / cell), up = top(e, p);
		const u = (ee % cell + .5) / cell - .5, v = (pp % cell + .5) / cell - .5, across = up ? u : v, along = up ? v : u, side = along < 0 ? -1 : 1;
		const dives = up ? !top(e, p + side) : top(e + side, p), light = 1 + relief * (Math.max(.3, (1 - 1.9 * across * across) * (dives ? 1 - 6.1 * Math.abs(along) ** 3 : 1) * (1 - .22 * across)) * 1.08 - 1);
		const c = dye[up ? cloth.warp[e]! : cloth.rows[p]!.dye], o = (y * w + x) * 4;
		for (let i = 0; i < 3; i++) im.data[o + i] = c[i]! * light;
		im.data[o + 3] = 255;
	}
	g.putImageData(im, 0, 0);
}

/** The icon of a machine, 16 or 32 pixels. */
export function drawIcon(canvas: HTMLCanvasElement, cloth: Cloth, px = 32, dark = false): void {
	const g = canvas.getContext("2d"), n = px / 8;
	if (!g) return;
	canvas.width = canvas.height = px;
	iconOf(cloth).forEach(({ dye, up }, i) => {
		const x = i % 8 * n, y = Math.floor(i / 8) * n;
		g.fillStyle = DYES[dye][dark ? 1 : 0];
		g.fillRect(x, y, n, n);
		g.fillStyle = "rgb(34 29 24 / 17%)";
		if (up) g.fillRect(x + n - 1, y, 1, n);
		else g.fillRect(x, y + n - 1, n, 1);
	});
}
