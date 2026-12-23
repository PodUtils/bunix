// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Codec, FRAME_HEAD, RAW_BYTES } from "../src/codec.ts";
import { codecWasm } from "./util.ts";

const codec = () => new Codec(codecWasm());

function roundTrip(c: Codec, data: Uint8Array): number {
	c.raw.fill(0xee);
	c.raw.set(data);
	const n = c.compress(data.length);
	const block = c.frame.slice(FRAME_HEAD, FRAME_HEAD + n);
	c.raw.fill(0x55);
	c.frame.fill(0x33);
	c.frame.set(block, FRAME_HEAD);
	assert.equal(c.decompress(n), data.length);
	assert.equal(Buffer.compare(c.raw.subarray(0, data.length), data), 0);
	return n;
}

test("round trip of random, equal and mixed data at many lengths", () => {
	const c = codec();
	for (const len of [0, 1, 4, 5, 12, 13, 14, 63, 64, 65, 255, 270, 4095, 4096, 65536, 65550, RAW_BYTES - 1, RAW_BYTES]) {
		roundTrip(c, randomBytes(len));
		roundTrip(c, new Uint8Array(len));
		roundTrip(c, new Uint8Array(len).fill(7));
		roundTrip(c, Uint8Array.from({ length: len }, (_, i) => (i % 13 === 0 ? i >> 5 : i % 7)));
	}
	for (let i = 0; i < 300; i++) {
		const d = new Uint8Array(randomInt(1, RAW_BYTES));
		for (let p = 0; p < d.length;) {
			const n = Math.min(d.length - p, randomInt(1, 3000));
			const kind = randomInt(3);
			if (kind === 0) d.set(randomBytes(n), p);
			else if (kind === 1) d.fill(randomInt(256), p, p + n);
			else if (p > 0) for (let k = 0, o = randomInt(1, p + 1); k < n; k++) d[p + k] = d[p + k - o]!;
			p += n;
		}
		roundTrip(c, d);
	}
});

test("real code compresses, and the time is good", () => {
	const c = codec(), file = readFileSync(process.execPath).subarray(0, 32 * 1048576);
	let out = 0;
	const t0 = performance.now();
	for (let at = 0; at < file.length; at += RAW_BYTES) {
		c.raw.set(file.subarray(at, at + RAW_BYTES));
		out += c.compress(RAW_BYTES);
	}
	const ms = performance.now() - t0;
	console.log(`# lz4: ${(file.length / out).toFixed(2)}x, ${(file.length / 1048576 / ms * 1000).toFixed(0)} MiB/s`);
	assert.ok(out < file.length * 0.8);
});

test("a damaged block gives an error or wrong bytes, but never leaves the buffers", () => {
	const c = codec();
	for (let i = 0; i < 20000; i++) {
		const n = randomInt(1, 600);
		c.frame.set(randomBytes(n), FRAME_HEAD);
		try {
			c.decompress(n);
		} catch (e) {
			assert.match(String(e), /lz4/);
		}
	}
});

test("XXH64 agrees with the known values", () => {
	const c = codec();
	assert.equal(c.hashRaw(0, 0n), 0xef46db3751d8e999n);
	c.raw.set(new TextEncoder().encode("abc"));
	assert.equal(c.hashRaw(3, 0n), 0x44bc2cf5ad770999n);
});

test("zero pages", () => {
	const c = codec();
	c.raw.fill(0);
	assert.equal(c.zeroPage(0), true);
	for (const at of [0, 1, 63, 64, 4095]) {
		c.raw[4096 + at] = 1;
		assert.equal(c.zeroPage(1), false);
		assert.equal(c.zeroPage(0), true);
		assert.equal(c.zeroPage(2), true);
		c.raw[4096 + at] = 0;
	}
	assert.equal(c.zeroPage(1), true);
});

test("overlapping matches repeat each byte in order up to the end of raw", () => {
	const c = codec();
	for (const offset of [1, 2, 3, 5, 7, 8, 15, 16, 17, 31]) {
		for (const length of [4, 15, 16, 17, 19, 260, RAW_BYTES - offset - 5]) {
			const block: number[] = [];
			const extra = (n: number) => {
				for (; n >= 255; n -= 255) block.push(255);
				block.push(n);
			};
			block.push((Math.min(offset, 15) << 4) | Math.min(length - 4, 15));
			if (offset >= 15) extra(offset - 15);
			for (let i = 0; i < offset; i++) block.push(i + 1);
			block.push(offset, 0);
			if (length >= 19) extra(length - 19);
			block.push(0x50, 33, 34, 35, 36, 37);
			c.frame.set(block, FRAME_HEAD);
			const n = c.decompress(block.length);
			assert.equal(n, offset + length + 5);
			const expected = Uint8Array.from({ length: n }, (_, i) => i % offset + 1);
			expected.set([33, 34, 35, 36, 37], n - 5);
			assert.deepEqual(c.raw.subarray(0, n), expected);
		}
	}
});

test("short matches can use the last literals and the preceding match", () => {
	const c = codec();
	for (const literals of [0, 1, 7, 14]) {
		for (const offset of [7, 8, 9, 15, 16, 17]) {
			for (const match of [4, 8, 9, 16, 17, 18]) {
				const expected = Array.from({ length: 32 }, (_, k) => k + 1);
				const block = [0xf0, 17, ...expected, 8, 0];
				expected.push(...expected.slice(-8, -4));
				for (let seq = 0; seq < 4; seq++) {
					block.push(literals << 4 | match - 4);
					for (let k = 0; k < literals; k++) {
						block.push(100 + k);
						expected.push(100 + k);
					}
					block.push(offset, 0);
					for (let k = 0; k < match; k++) expected.push(expected[expected.length - offset]!);
				}
				block.push(0x50, 41, 42, 43, 44, 45);
				expected.push(41, 42, 43, 44, 45);
				c.frame.set(block, FRAME_HEAD);
				assert.equal(c.decompress(block.length), expected.length);
				assert.deepEqual(c.raw.subarray(0, expected.length), Uint8Array.from(expected));
			}
		}
	}
});
