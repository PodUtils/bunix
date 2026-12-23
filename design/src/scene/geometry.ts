// SPDX-License-Identifier: 0BSD
// The shape of the cloth: how it is wound on the wood and lies on the page,
// the mesh, and the camera. One unit is about a hand. The length of the
// cloth never changes: rolling and unrolling is one number, `out`.

import { ENDS } from "../draft.ts";

/** The whole bolt; what is pulled out when Linux is awake; the widest cloth; points along the length. */
export const LENGTH = 11.2, AWAKE = 4.55, WIDTH = 4.8, SAMPLES = 449;
/** Rows for each unit of the length. */
export const PICKS = 26;
export const CORE = .24, PLY = .073;
const mix = (a: number, b: number, x: number) => a + (b - a) * x;
const pitch = PLY / (2 * Math.PI);
const hemY = PLY + .009;

/** The length of the spiral up to the radius `r`. */
function primitive(r: number): number {
	const h = Math.hypot(r, pitch);
	return (r * h + pitch * pitch * Math.asinh(r / pitch)) / (2 * pitch);
}
const origin = primitive(CORE);

// Invert the polar arc integral. The area radius supplies the first iterate.
function radius(length: number): number {
	let r = Math.sqrt(CORE * CORE + 2 * pitch * length);
	r -= (primitive(r) - origin - length) * pitch / Math.hypot(r, pitch);
	return r;
}

/** The path of the cloth when `out` is pulled out: for each point y, z and the normal. Gives the height of the axis. */
export function wind(table: Float32Array, out: number): number {
	const stored = LENGTH - out;
	const outer = Math.sqrt(CORE * CORE + 2 * pitch * stored);
	const last = radius(stored);
	const angle = 1.32;
	const tangent = angle - Math.atan(pitch / last);
	const y0 = outer + last * Math.cos(angle);
	const z0 = last * Math.sin(angle);
	const bend = (y0 - hemY) / (1 - Math.cos(tangent));
	const run = bend * tangent;
	for (let i = 0; i < SAMPLES; i++) {
		const s = i * LENGTH / (SAMPLES - 1);
		let y, z, ny, nz;
		if (s < stored) {
			const r = radius(s);
			const a = angle + (r - last) / pitch;
			const cs = Math.cos(a), sn = Math.sin(a);
			const h = Math.hypot(r, pitch);
			y = outer + r * cs;
			z = r * sn;
			ny = (r * cs + pitch * sn) / h;
			nz = (r * sn - pitch * cs) / h;
		} else if (s - stored < run) {
			const a = tangent - (s - stored) / bend;
			ny = Math.cos(a);
			nz = Math.sin(a);
			y = hemY + bend * (1 - ny);
			z = z0 + bend * (Math.sin(tangent) - nz);
		} else {
			ny = 1;
			nz = 0;
			y = hemY;
			z = z0 + bend * Math.sin(tangent) + s - stored - run;
		}
		const k = i * 4;
		table[k] = y;
		table[k + 1] = z;
		table[k + 2] = ny;
		table[k + 3] = nz;
	}
	return outer;
}

/** Four numbers for each vertex: two for the place, the kind of the thing, and one more. The shaders make points from them. */
export function makeMesh(): { vertices: Float32Array; indices: Uint16Array; solid: number } {
	const vertices: number[] = [], indices: number[] = [];
	const patch = (nx: number, ny: number, vertexAt: (u: number, v: number) => number[]): void => {
		const base = vertices.length / 4;
		for (let j = 0; j <= ny; j++) {
			for (let i = 0; i <= nx; i++) vertices.push(...vertexAt(i / nx, j / ny));
		}
		for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
			const a = base + j * (nx + 1) + i, b = a + nx + 1;
			indices.push(a, b, a + 1, a + 1, b, b + 1);
		}
	};
	patch(18, SAMPLES - 1, (u, v) => [u, v, 0, 0]);
	for (const u of [0, 1]) patch(1, SAMPLES - 1, (d, v) => [u, v, 1, d]);
	patch(18, 1, (u, d) => [u, 1, 2, d]);
	// Turned spindle, with a shallow bevel on each end grain face.
	const profile = [
		[-2.68, 0], [-2.68, .202], [-2.662, .224], [-2.63, .232],
		[-2.53, .232], [-2.515, .221], [-2.50, .232], [-2.4, CORE],
		[2.4, CORE], [2.50, .232], [2.515, .221], [2.53, .232],
		[2.63, .232], [2.662, .224], [2.68, .202], [2.68, 0]
	];
	for (let i = 1; i < profile.length; i++) {
		patch(1, 56, (u, v) => [...profile[i - 1 + u]!, 3, v]);
	}
	for (let i = 0; i < ENDS; i++) patch(1, 12, (u, v) => [i, v, 4, u]);
	for (let i = 0; i < ENDS; i++) patch(1, 5, (u, v) => [i, v, 5, u]);
	patch(1, 80, (u, v) => [u, v, 6, 0]);
	const solid = indices.length;
	patch(1, 1, (u, v) => [u, v, 7, 0]);
	return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices), solid };
}

export interface Camera {
	/** Degrees to the side, and above the page. */
	yaw: number;
	elevation: number;
}
export const CAMERA: Camera = { yaw: -15, elevation: 43 };
/** A part of the window, in CSS pixels. */
export type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** The middle of the view, the distance, and the width of the lens (22 degrees from top to bottom). */
const LOOK_Y = .34, LOOK_Z = 1.86, FAR = 13, LENS = 1 / Math.tan(11 * Math.PI / 180);
type Rows = readonly (readonly [number, number, number, number])[];

/** The camera as three rows: to the right, up, and away. */
export function camera({ yaw, elevation }: Camera): Rows {
	const rad = Math.PI / 180, sy = Math.sin(yaw * rad), cy = Math.cos(yaw * rad), se = Math.sin(elevation * rad), ce = Math.cos(elevation * rad);
	return [
		[LENS * cy, 0, -LENS * sy, LENS * sy * LOOK_Z],
		[-LENS * se * sy, LENS * ce, -LENS * se * cy, LENS * (se * cy * LOOK_Z - ce * LOOK_Y)],
		[-ce * sy, -se, -ce * cy, FAR + se * LOOK_Y + ce * cy * LOOK_Z],
	];
}
export const dot = (r: readonly number[], x: number, y: number, z: number): number => r[0]! * x + r[1]! * y + r[2]! * z + r[3]!;

/** What the cloth takes of the picture when it comes `reach` far over the page: the wood, the roll, and the hem. */
export function frame(rows: Rows, reach: number): { left: number; right: number; top: number; bottom: number } {
	const all = [-2.68, 2.68].flatMap((x) => ([[.44, -.47], [.91, 0], [.09, reach]] as const).map(([y, z]) => { const w = dot(rows[2]!, x, y, z); return [dot(rows[0]!, x, y, z) / w, dot(rows[1]!, x, y, z) / w] as const; }));
	return { left: Math.min(...all.map((p) => p[0])), right: Math.max(...all.map((p) => p[0])), top: Math.max(...all.map((p) => p[1])), bottom: Math.min(...all.map((p) => p[1])) };
}
/** How far the hem of an awake cloth and of a rolled one comes. */
export const REACH = 4.7, ROLLED = 1.9;

/** The scale and the shift that put `f` into the box `area` of the window: x and y are its middle, from the left and the top. */
export function fit(f: ReturnType<typeof frame>, area: Box): { scale: number; x: number; y: number } {
	const scale = Math.min(area.width / (f.right - f.left), area.height / (f.top - f.bottom)) * .965;
	return { scale, x: area.left + area.width / 2 - scale * (f.right + f.left) / 2, y: area.top + area.height / 2 + scale * (f.top + f.bottom) / 2 };
}

/**
 * The camera as four texels at `k`: three rows of the transform, and the view
 * from straight above for the way into Linux. The awake cloth fits in `area`,
 * and each other pose has the same scale, so nothing jumps.
 */
export function projection(dst: Float32Array, k: number, bounds: Box, area: Box, { yaw, elevation }: Camera, screen: number, wide: number, reach = REACH): void {
	const rows = camera({ yaw: yaw * (1 - screen), elevation: mix(elevation, 90, screen) }), { scale, x, y } = fit(frame(rows, reach), area), bw = Math.max(1, bounds.width), bh = Math.max(1, bounds.height);
	const sx = 2 * scale / bw, sy = 2 * scale / bh, tx = 2 * (x - bounds.left) / bw - 1, ty = 1 - 2 * (y - bounds.top) / bh;
	for (let i = 0; i < 4; i++) {
		dst[k + i] = sx * rows[0]![i]! + tx * rows[2]![i]!;
		dst[k + 4 + i] = sy * rows[1]![i]! + ty * rows[2]![i]!;
		dst[k + 8 + i] = rows[2]![i]!;
	}
	// The window is full of cloth.
	const aspect = bw / bh, span = Math.min(.97 * wide, 8.8 * aspect);
	dst.set([screen, 2 / span, 2 * aspect / span, .81], k + 12);
}
