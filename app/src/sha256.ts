// SPDX-License-Identifier: 0BSD
// SHA-256 of data that comes in pieces (FIPS 180-4). The browser has this
// hash only for data that is in memory as a whole, and an image is too large
// for that on a small PC.

/** The first 32 bits of the fractional parts of the cube roots (K) and square roots (H) of the first primes. */
const K = new Int32Array(64), H = new Int32Array(8);
for (let n = 2, i = 0; i < 64; n++) {
	let prime = true;
	for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
	if (!prime) continue;
	const bits = (x: number) => (x - Math.floor(x)) * 2 ** 32 | 0;
	if (i < 8) H[i] = bits(Math.sqrt(n));
	K[i++] = bits(Math.cbrt(n));
}

export class Sha256 {
	#h = H.slice();
	#w = new Int32Array(64);
	#rest = new Uint8Array(64);
	#fill = 0;
	#bytes = 0;

	#block(b: Uint8Array, at: number): void {
		const w = this.#w, h = this.#h;
		for (let i = 0; i < 16; i++, at += 4) w[i] = b[at]! << 24 | b[at + 1]! << 16 | b[at + 2]! << 8 | b[at + 3]!;
		for (let i = 16; i < 64; i++) {
			const x = w[i - 15]!, y = w[i - 2]!;
			w[i] = w[i - 16]! + w[i - 7]! + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10) | 0;
		}
		let a = h[0]!, b2 = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!;
		for (let i = 0; i < 64; i++) {
			const t = k + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i]! + w[i]! | 0;
			const u = ((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b2 ^ a & c ^ b2 & c) | 0;
			k = g; g = f; f = e; e = d + t | 0; d = c; c = b2; b2 = a; a = t + u | 0;
		}
		[a, b2, c, d, e, f, g, k].forEach((x, i) => { h[i] = h[i]! + x | 0; });
	}

	update(b: Uint8Array): this {
		this.#bytes += b.length;
		let at = 0;
		if (this.#fill) {
			at = Math.min(64 - this.#fill, b.length);
			this.#rest.set(b.subarray(0, at), this.#fill);
			this.#fill += at;
			if (this.#fill < 64) return this;
			this.#block(this.#rest, 0);
			this.#fill = 0;
		}
		for (; at + 64 <= b.length; at += 64) this.#block(b, at);
		this.#rest.set(b.subarray(at));
		this.#fill = b.length - at;
		return this;
	}

	/** The hash as 64 hexadecimal digits. Call it once. */
	hex(): string {
		const end = new Uint8Array(this.#fill < 56 ? 64 : 128), dv = new DataView(end.buffer);
		end.set(this.#rest.subarray(0, this.#fill));
		end[this.#fill] = 0x80;
		dv.setBigUint64(end.length - 8, BigInt(this.#bytes) * 8n);
		for (let at = 0; at < end.length; at += 64) this.#block(end, at);
		return Array.from(this.#h, (x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
	}
}
