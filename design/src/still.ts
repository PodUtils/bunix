// SPDX-License-Identifier: 0BSD
// The same cloth without WebGL: many weak PCs have a graphics card that the
// browser does not trust. It is drawn once for each change on a 2D canvas,
// row by row along the same path and with the same camera as the scene.

import { DYES, ENDS } from "./draft.ts";
import { drawFlat } from "./flat.ts";
import { LOGOS } from "./logos.ts";
import { AWAKE, CAMERA, camera, CORE, dot, fit, frame, LENGTH, PICKS, REACH, SAMPLES, WIDTH, wind, type Box } from "./scene/geometry.ts";
import { ASLEEP, LABEL, labelOf, type Look } from "./scene/look.ts";

const CELL = 6;
type Point = readonly [number, number];
const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** How much of the cloth is pulled out when it rests. */
export function restOf({ cloth, pose }: Look): number {
	const field = cloth.picks / PICKS;
	return pose === "asleep" ? ASLEEP : pose === "making" || pose === "bare" ? field : Math.min(field, AWAKE);
}

/** The window full of cloth, seen from straight above. */
export function drawAbove(canvas: HTMLCanvasElement, look: Look, w: number, h: number, dark: boolean): void {
	const cell = Math.ceil(w / look.cloth.ends);
	drawFlat(canvas, look.cloth, { cell, dark, relief: .7, from: 8, picks: Math.min(look.cloth.picks - 8, Math.ceil(h / cell)) });
}

/**
 * Draw `look` on a canvas that lies over `box`, so that the cloth is in
 * `place`. Both are in CSS pixels. `out`: how much is pulled out now, on the
 * way to another pose.
 */
export function drawStill(canvas: HTMLCanvasElement, look: Look, box: Box, place: Box, dark: boolean, out = restOf(look)): void {
	const { cloth, pose, part, at } = look;
	const px = Math.min(2, devicePixelRatio || 1), g = canvas.getContext("2d", { willReadFrequently: true });
	if (!g || !box.width || !box.height) return;
	Object.assign(canvas, { width: Math.round(box.width * px), height: Math.round(box.height * px) });
	const rows = camera(CAMERA), { scale, x: mx, y: my } = fit(frame(rows, REACH), place), see = (x: number, y: number, z: number): Point => {
		const w = dot(rows[2]!, x, y, z);
		return [(mx - box.left + scale * dot(rows[0]!, x, y, z) / w) * px, (my - box.top - scale * dot(rows[1]!, x, y, z) / w) * px];
	};
	const bare = pose === "making" || pose === "bare", field = cloth.picks / PICKS, stored = LENGTH - out;
	const table = new Float32Array(SAMPLES * 8), roll = wind(table, out), half = WIDTH * cloth.ends / ENDS / 2, woven = pose === "making" ? part : pose === "bare" ? 0 : 1;
	/** The place, the slope and the light of the cloth at `s` from its inner end: the folds are those of the shader. */
	const path = (s: number, u: number) => {
		const n = Math.max(0, Math.min(1, s / LENGTH)) * (SAMPLES - 1), i = Math.min(SAMPLES - 2, Math.floor(n)), f = n - i, v = (k: number) => table[i * 4 + k]! * (1 - f) + table[i * 4 + 4 + k]! * f;
		const along = s - stored, edge = bare ? 0 : smooth(.75, 1.55, along) * smooth(0, .65, LENGTH - s), d = along - .18 * u + .08 * Math.sin(4 * u), a = d - 2.06, b = d - 3.42 - .25 * u;
		return { y: v(0) + edge * (.12 * Math.exp(-5.4 * a * a) + .19 * (.3 + .7 * smooth(.12, .88, u)) * Math.exp(-7 * b * b)), z: v(1), up: v(2), out: v(3) };
	};
	const at2 = (s: number, u: number): Point => { const p = path(s, u); return see((u - .5) * 2 * half, p.y, p.z); }, line = (points: Point[]) => { g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); };
	const end = bare ? stored + out * woven : LENGTH, thin = Math.max(1, scale * px * .0042), ink = (dye: string) => DYES[dye as keyof typeof DYES][dark ? 1 : 0];

	// The shadow on the page, then the wood.
	const low = (x: number, z: number) => see(x, 0, z), last = path(LENGTH, .5).z;
	g.save();
	g.filter = `blur(${Math.round(scale * px * .03)}px)`;
	g.fillStyle = dark ? "rgb(0 0 0 / 50%)" : "rgb(33 41 43 / 26%)";
	line([low(-half + .05, -.3), low(half + .32, -.3), low(half + .3, bare ? .9 : last + .1), low(-half + .08, bare ? .9 : last + .12)]);
	g.fill();
	line([low(-2.6, -.25), low(2.95, -.25), low(2.95, .3), low(-2.6, .3)]);
	g.fill();
	g.restore();
	const [a, b, c] = [see(-2.68, roll, 0), see(2.68, roll, 0), see(-2.68, roll + CORE, 0)];
	g.lineCap = "round";
	g.lineWidth = Math.hypot(a[0] - c[0], a[1] - c[1]) * 2.1;
	g.strokeStyle = dark ? "#8d7152" : "#a3835f";
	line([a, b]);
	g.stroke();
	g.lineCap = "butt";

	// Single threads: the bare warp, or the fringe.
	const thread = (e: number, points: Point[], w: number) => { g.strokeStyle = ink(cloth.warp[e]!); g.lineWidth = w; line(points); g.stroke(); };
	if (bare && woven < 1) for (let e = 0; e < cloth.ends; e++) {
		const u = (e + .5) / cloth.ends, p = path(LENGTH, u);
		thread(e, [...Array.from({ length: 12 }, (_, i) => at2(Math.min(LENGTH, end + i * .12), u)), at2(LENGTH, u), see((u - .5) * 2 * half, 0, p.z + .35 + .4 * ((e * 7919) % 97) / 97)], thin * 1.5);
	} else if (!bare) for (let e = 0; e < cloth.ends; e++) {
		const u = (e + .5) / cloth.ends, p = path(LENGTH, u), long = .12 + .12 * ((e * 7919) % 97) / 97;
		thread(e, [at2(LENGTH, u), see((u - .5) * 2 * half + .02, 0, p.z + long)], thin * 2);
	}

	// The cloth, from the back of the roll to the hem.
	const tile = document.createElement("canvas"), bad = pose === "fault" ? cloth.parts.find((p) => p.id === at && p.picks) ?? cloth.parts.find((p) => p.id === "base")! : null, gap = bad ? bad.from + .55 * bad.picks : Infinity;
	let open = false;
	drawFlat(tile, cloth, { cell: CELL, dark, relief: .55 });
	for (let s = stored - Math.PI * roll * .62, step = .5 / PICKS; s < end; s += step) {
		const pick = (s - LENGTH + field) * PICKS, row = pick < 0 ? 8 + ((pick % 48) + 48) % 48 : pick, p = at2(s, 0), q = at2(s, 1), next = at2(Math.min(end, s + step), 0), { up, out: front } = path(s, .5), near = path(s + .05, .5).y - path(s - .05, .5).y;
		if (Math.abs(pick - gap) < 2.5) {
			// One sees the warp between the rows that are there.
			g.setTransform(1, 0, 0, 1, 0, 0);
			if (!open) for (let e = 0; e < cloth.ends; e++) { const u = (e + .5) / cloth.ends; thread(e, [at2(s - .2 / PICKS, u), at2(s + 5.4 / PICKS, u)], thin * 1.7); }
			open = true;
			continue;
		}
		const high = step * PICKS * CELL;
		g.setTransform((q[0] - p[0]) / tile.width, (q[1] - p[1]) / tile.width, (next[0] - p[0]) / high, (next[1] - p[1]) / high, p[0], p[1]);
		g.drawImage(tile, 0, Math.min(tile.height - high, row * CELL), tile.width, high, 0, 0, tile.width, high + 1);
		// The window is at the upper left behind the reader.
		const shade = .42 * (.98 - Math.min(1.1, Math.max(0, up * .85 + front * .36 - near * 1.1))) + (s < stored ? 0 : .2 * Math.exp(-9 * (s - stored)));
		g.fillStyle = `rgb(24 26 24 / ${Math.round(100 * Math.max(0, Math.min(.6, shade)))}%)`;
		g.fillRect(0, 0, tile.width, high + 1);
	}
	// The label with the logo, 24 units wide.
	const [le, lp] = labelOf(cloth), corner = (x: number, y: number) => at2(LENGTH - field + lp / PICKS + y * LABEL, le / cloth.ends + x * LABEL / 2 / half), [o, r, d] = [corner(-1, -1), corner(1, -1), corner(-1, 1)];
	if (!bare && LOGOS[cloth.system] && LENGTH - field + lp / PICKS - LABEL > stored - roll) {
		g.setTransform((r[0] - o[0]) / 24, (r[1] - o[1]) / 24, (d[0] - o[0]) / 24, (d[1] - o[1]) / 24, o[0], o[1]);
		g.fillStyle = dark ? "#cfc5ae" : "#e2d8c1";
		g.fillRect(0, 0, 24, 24);
		g.strokeStyle = ink("madder");
		g.lineWidth = .45;
		g.setLineDash([1.3, 1.1]);
		g.strokeRect(1.7, 1.7, 20.6, 20.6);
		g.setLineDash([]);
		g.translate(4.6, 4.6);
		g.scale(14.8 / 24, 14.8 / 24);
		g.fillStyle = "#2b4a57";
		g.fill(new Path2D(LOGOS[cloth.system]!));
	}
	g.setTransform(1, 0, 0, 1, 0, 0);
	if (!bad) return;
	// The loose thread.
	g.strokeStyle = dark ? "#e39a86" : "#9a3b2e";
	g.lineWidth = thin * 2.2;
	const from = path(LENGTH - field + field * gap / cloth.picks, 0);
	line(Array.from({ length: 40 }, (_, i) => { const t = i / 39, w = t * 8; return see(-half - .34 * Math.sin(w) - .3 * t, .03 + from.y * Math.exp(-12 * t), from.z + .27 * (1 - Math.cos(w)) + .34 * t); }));
	g.stroke();
}
