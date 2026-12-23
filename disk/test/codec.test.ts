// SPDX-License-Identifier: 0BSD
// The WebAssembly codec against the plain JavaScript one, on tables of data
// shapes, and on input that is not correct.
//
//   node --test disk/test/codec.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { Codec } from "../src/codec.ts";
import * as js from "../bench/lz4-js.ts";
import { random } from "./random.ts";

const K = 1024;
const c = new Codec([64 * K, 80 * K, 64 * K]);
const [SRC, MID, OUT] = c.buffers as [number, number, number];

/** Data of n bytes for each shape. */
const shapes: Record<string, (n: number, r: () => number) => Uint8Array> = {
	zeros: (n) => new Uint8Array(n),
	random: (n, r) => Uint8Array.from({ length: n }, () => r() * 256),
	text: (n, r) => Uint8Array.from({ length: n }, () => "etaoin shrdlu".charCodeAt(r() * 13)),
	"period 1 to 20": (n, r) => { const p = 1 + Math.floor(r() * 20); return Uint8Array.from({ length: n }, (_, i) => i % p * 7); },
	"runs and noise": (n, r) => {
		const out = new Uint8Array(n);
		for (let i = 0; i < n;) {
			const len = Math.floor(r() * 700), v = r() * 256, noise = r() < 0.4;
			for (let e = Math.min(n, i + len); i < e; i++) out[i] = noise ? r() * 256 : v;
			i++;
		}
		return out;
	},
};
const sizes = [0, 1, 4, 12, 13, 17, 64, 255, 4095, 4096, 12288, 65535, 65536];

for (const [name, make] of Object.entries(shapes)) test(`round trip: ${name}`, () => {
	const r = random(name.length);
	for (const n of sizes) for (let i = 0; i < 12; i++) {
		const data = make(n, r);
		c.u8.set(data, SRC);
		assert.equal(c.hash(SRC, n, i), js.xxh32(data, i), "both hashes agree");
		const len = c.compress(SRC, n, MID, 80 * K);
		assert.ok(len > 0, `compress ${n}`);
		const packed = c.u8.slice(MID, MID + len);
		c.u8.fill(0xaa, OUT, OUT + n + 32);
		assert.ok(c.decompress(MID, len, OUT, n));
		assert.deepEqual(c.u8.subarray(OUT, OUT + n), data);
		const other = new Uint8Array(n);
		assert.ok(js.decompress(packed, other), "the second reader takes it");
		assert.deepEqual(other, data);
		const mine = new Uint8Array(80 * K), k = js.compress(data, mine);
		c.u8.set(mine.subarray(0, k), MID);
		assert.ok(c.decompress(MID, k, OUT, n), "it reads the second writer's output");
		assert.deepEqual(c.u8.subarray(OUT, OUT + n), data);
		assert.equal(c.compress(SRC, n, MID, len - 1), 0, "no room");
	}
});

test("XXH32 has the published values", () => {
	const of = (s: string, seed: number) => {
		c.u8.set(new TextEncoder().encode(s), SRC);
		return c.hash(SRC, s.length, seed);
	};
	assert.equal(of("", 0), 0x02cc5d05);
	assert.equal(of("a", 0), 0x550d7456);
	assert.equal(of("abc", 0), 0x32d153ff);
	assert.equal(of("Nobody inspects the spammish repetition", 0), 0xe2293b2f);
});

test("damaged input never writes past the output, and never loops", () => {
	const r = random(7);
	for (let i = 0; i < 20000; i++) {
		const n = 1 + Math.floor(r() * 5000), data = shapes["runs and noise"]!(n, r);
		c.u8.set(data, SRC);
		const len = c.compress(SRC, n, MID, 80 * K);
		for (let k = 1 + r() * 4; k > 0; k--) c.u8[MID + Math.floor(r() * len)] = r() * 256;
		c.u8.fill(0x55, OUT + n, OUT + n + 64);
		c.decompress(MID, len, OUT, n);
		for (let k = 32; k < 64; k++) assert.equal(c.u8[OUT + n + k], 0x55);
	}
});

test("zeros() finds the all-zero blocks", () => {
	const r = random(9);
	for (let i = 0; i < 2000; i++) {
		c.u8.fill(0, SRC, SRC + 64 * K);
		let want = 0xffff;
		for (let b = 0; b < 16; b++) if (r() < 0.5) {
			c.u8[SRC + b * 4096 + Math.floor(r() * 4096)] = 1;
			want &= ~(1 << b);
		}
		assert.equal(c.zeros(SRC, 16), want);
	}
});
