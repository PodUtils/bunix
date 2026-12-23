// SPDX-License-Identifier: 0BSD
// The pieces of memory of one request.

export const sizeOf = (views: Uint8Array[]): number => views.reduce((n, v) => n + v.length, 0);

/** Copy `data` to byte `at` of the views. */
export function copyIn(views: Uint8Array[], at: number, data: Uint8Array): void {
	for (const v of views) {
		if (!data.length) return;
		if (at >= v.length) {
			at -= v.length;
			continue;
		}
		const n = Math.min(v.length - at, data.length);
		v.set(data.subarray(0, n), at);
		data = data.subarray(n);
		at = 0;
	}
}
