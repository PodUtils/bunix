// SPDX-License-Identifier: 0BSD
/** The guest names all sizes: no window is larger than what X can have. */
const MAX_SIDE = 8192;

export interface Icon {
	width: number;
	height: number;
	rgba: Uint8Array<ArrayBuffer>;
}

export interface SurfaceInfo {
	id: string;
	app: string;
	title: string;
	width: number;
	height: number;
	icon: Icon | null;
}

export function key(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 64 && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(value);
}

export function size(width: unknown, height: unknown): boolean {
	return typeof width === "number" && typeof height === "number" &&
		Number.isInteger(width) && Number.isInteger(height) &&
		width > 0 && width <= MAX_SIDE && height > 0 && height <= MAX_SIDE;
}

export function title(value: unknown): string {
	if (typeof value !== "string") return "";
	let out = "", count = 0;
	// Bound the scan even when a guest sends a long string of controls.
	for (const ch of value.slice(0, 512).trim()) {
		if (/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(ch)) continue;
		out += ch;
		if (++count === 120) break;
	}
	return out.trim();
}

export function icon(value: unknown): Icon | null {
	if (!value || typeof value !== "object") return null;
	const { width, height, rgba } = value as Partial<Icon>;
	if (width === undefined || height === undefined || !size(width, height) ||
		width > 256 || height > 256 || !(rgba instanceof Uint8Array) ||
		!(rgba.buffer instanceof ArrayBuffer) || rgba.byteLength !== width * height * 4) return null;
	return { width, height, rgba: new Uint8Array(rgba) };
}

export function surfaceInfo(value: unknown): SurfaceInfo | null {
	if (!value || typeof value !== "object") return null;
	const m = value as Partial<SurfaceInfo>;
	if (!key(m.id) || !key(m.app) || m.width === undefined || m.height === undefined || !size(m.width, m.height)) return null;
	return { id: m.id, app: m.app, title: title(m.title), width: m.width, height: m.height, icon: icon(m.icon) };
}
