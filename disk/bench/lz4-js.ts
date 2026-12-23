// SPDX-License-Identifier: 0BSD
// LZ4 block format in plain JavaScript. The disk does not use it: the
// benchmark compares it with the WebAssembly codec, and the tests use it as
// a second, independent reader and writer of the format.

const table = new Uint16Array(4096);

/** Compress src into dst; the result is the length, or 0 if it does not fit. */
export function compress(src: Uint8Array, dst: Uint8Array): number {
	const n = src.length, last = n - 12, matchEnd = n - 5;
	let ip = 1, anchor = 0, op = 0;
	table.fill(0);
	const length = (v: number) => {
		for (; v >= 255; v -= 255) dst[op++] = 255;
		dst[op++] = v;
	};
	const literals = (end: number) => {
		if (end - anchor < 32) while (anchor < end) dst[op++] = src[anchor++]!;
		else {
			dst.set(src.subarray(anchor, end), op);
			op += end - anchor;
			anchor = end;
		}
	};
	const word = (p: number) => src[p]! | src[p + 1]! << 8 | src[p + 2]! << 16 | src[p + 3]! << 24;
	while (ip <= last) {
		let skip = 64, m = 0, found = false;
		while (ip <= last) {
			const w = word(ip), h = Math.imul(w, 0x9e3779b1) >>> 20;
			m = table[h]!;
			table[h] = ip;
			if (word(m) === w) { found = true; break; }
			ip += skip++ >> 6;
		}
		if (!found) break;
		while (ip > anchor && m > 0 && src[ip - 1] === src[m - 1]) { ip--; m--; }
		let e = ip + 4, f = m + 4;
		while (e < matchEnd && src[e] === src[f]) { e++; f++; }
		const lit = ip - anchor, len = e - ip - 4, dist = ip - m;
		if (op + lit + lit / 255 + len / 255 + 8 > dst.length) return 0;
		dst[op++] = Math.min(lit, 15) << 4 | Math.min(len, 15);
		if (lit >= 15) length(lit - 15);
		literals(ip);
		dst[op++] = dist;
		dst[op++] = dist >> 8;
		if (len >= 15) length(len - 15);
		ip = anchor = e;
		if (ip <= last) table[Math.imul(word(ip - 2), 0x9e3779b1) >>> 20] = ip - 2;
	}
	const lit = n - anchor;
	if (op + lit + lit / 255 + 2 > dst.length) return 0;
	dst[op++] = Math.min(lit, 15) << 4;
	if (lit >= 15) length(lit - 15);
	literals(n);
	return op;
}

/** Decompress src into dst; false if src is not correct or does not fill dst. */
export function decompress(src: Uint8Array, dst: Uint8Array): boolean {
	const iend = src.length, oend = dst.length;
	let ip = 0, op = 0;
	while (ip < iend) {
		const token = src[ip++]!;
		let len = token >> 4, b;
		if (len === 15) do {
			if (ip >= iend) return false;
			len += b = src[ip++]!;
		} while (b === 255);
		if (len > iend - ip || len > oend - op) return false;
		if (len < 32) for (const e = op + len; op < e;) dst[op++] = src[ip++]!;
		else {
			dst.set(src.subarray(ip, ip + len), op);
			ip += len;
			op += len;
		}
		if (ip === iend) return op === oend;
		if (iend - ip < 2) return false;
		const dist = src[ip]! | src[ip + 1]! << 8;
		ip += 2;
		if (!dist || dist > op) return false;
		len = token & 15;
		if (len === 15) do {
			if (ip >= iend) return false;
			len += b = src[ip++]!;
		} while (b === 255);
		len += 4;
		if (len > oend - op) return false;
		if (dist >= len && len >= 32) {
			dst.copyWithin(op, op - dist, op - dist + len);
			op += len;
		} else for (const e = op + len; op < e; op++) dst[op] = dst[op - dist]!;
	}
	return false;
}

/** XXH32 of src. */
export function xxh32(src: Uint8Array, seed: number): number {
	const P1 = 0x9e3779b1, P2 = 0x85ebca77, P3 = 0xc2b2ae3d, P4 = 0x27d4eb2f, P5 = 0x165667b1;
	const rotl = (x: number, r: number) => x << r | x >>> 32 - r;
	const dv = new DataView(src.buffer, src.byteOffset, src.length), n = src.length;
	let p = 0, h;
	if (n >= 16) {
		let a = seed + P1 + P2 | 0, b = seed + P2 | 0, c = seed | 0, d = seed - P1 | 0;
		for (; p + 16 <= n; p += 16) {
			a = Math.imul(rotl(a + Math.imul(dv.getInt32(p, true), P2) | 0, 13), P1);
			b = Math.imul(rotl(b + Math.imul(dv.getInt32(p + 4, true), P2) | 0, 13), P1);
			c = Math.imul(rotl(c + Math.imul(dv.getInt32(p + 8, true), P2) | 0, 13), P1);
			d = Math.imul(rotl(d + Math.imul(dv.getInt32(p + 12, true), P2) | 0, 13), P1);
		}
		h = rotl(a, 1) + rotl(b, 7) + rotl(c, 12) + rotl(d, 18) | 0;
	} else h = seed + P5 | 0;
	h = h + n | 0;
	for (; p + 4 <= n; p += 4) h = Math.imul(rotl(h + Math.imul(dv.getInt32(p, true), P3) | 0, 17), P4);
	for (; p < n; p++) h = Math.imul(rotl(h + Math.imul(src[p]!, P5) | 0, 11), P1);
	h = Math.imul(h ^ h >>> 15, P2);
	h = Math.imul(h ^ h >>> 13, P3);
	return (h ^ h >>> 16) >>> 0;
}
