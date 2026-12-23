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
	for (let i = 0; i < 60; i++) patch(1, 5, (u, v) => [i, v, 5, u]);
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

/**
 * The camera as four texels at `k`: three rows of the transform, and the view
 * from straight above for the way into Linux. The awake cloth fits in `area`,
 * and each other pose has the same scale, so nothing jumps. `reach`: how far
 * the cloth comes over the page.
 */
export function projection(dst: Float32Array, k: number, bounds: Box, area: Box, camera: Camera, screen: number, wide: number, reach = 4.7): void {
	const rad = Math.PI / 180;
	const yaw = (camera.yaw) * rad * (1 - screen);
	const el = (camera.elevation * (1 - screen) + 90 * screen) * rad;
	const sy = Math.sin(yaw), cy = Math.cos(yaw), se = Math.sin(el), ce = Math.cos(el);
	const d = 13;
	const f = 1 / Math.tan(11 * rad), aspect = bounds.width / Math.max(1, bounds.height);
	const cx = 0, hy = .34, cz = 1.86;
	const a = [cy, 0, -sy, -cy * cx + sy * cz] as const;
	const b = [-se * sy, ce, -se * cy, se * sy * cx - ce * hy + se * cy * cz] as const;
	const w = [-ce * sy, -se, -ce * cy, d + ce * sy * cx + se * hy + ce * cy * cz] as const;
	let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
	for (const x of [-2.68, 2.68]) for (const [y, z] of [[.44, -.47], [.91, 0], [.09, reach]] as const) {
		const depth = w[0] * x + w[1] * y + w[2] * z + w[3];
		const u = f * (a[0] * x + a[2] * z + a[3]) / depth;
		const v = f * (b[0] * x + b[1] * y + b[2] * z + b[3]) / depth;
		left = Math.min(left, u);
		right = Math.max(right, u);
		bottom = Math.min(bottom, v);
		top = Math.max(top, v);
	}
	const scale = Math.min(area.width / (right - left), area.height / (top - bottom)) * .965;
	const sx = 2 * scale / Math.max(1, bounds.width), sv = 2 * scale / Math.max(1, bounds.height);
	const tx = 2 * (area.left - bounds.left + area.width / 2) / bounds.width - 1 - sx * (right + left) / 2;
	const ty = 1 - 2 * (area.top - bounds.top + area.height / 2) / bounds.height - sv * (top + bottom) / 2;
	for (let i = 0; i < 4; i++) {
		dst[k + i] = sx * f * a[i]! + tx * w[i]!;
		dst[k + 4 + i] = sv * f * b[i]! + ty * w[i]!;
		dst[k + 8 + i] = w[i]!;
	}
	// The window is full of cloth.
	const span = Math.min(.97 * wide, 8.8 * aspect);
	dst[k + 12] = screen;
	dst[k + 13] = 2 / span;
	dst[k + 14] = 2 * aspect / span;
	dst[k + 15] = .81;
}
