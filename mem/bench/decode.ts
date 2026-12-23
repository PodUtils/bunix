// SPDX-License-Identifier: 0BSD
// node mem/bench/decode.ts BEFORE.wasm AFTER.wasm INPUT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Codec, FRAME_HEAD, RAW_BYTES } from "../src/codec.ts";

const [before, after, input] = process.argv.slice(2);
if (!before || !after || !input) throw new Error("give the two codec files and the input file");
const codecs = [new Codec(readFileSync(before)), new Codec(readFileSync(after))];
const data = readFileSync(input);
if (!data.length) throw new Error("the input file is empty");
const blocks: Uint8Array[] = [];
for (let at = 0; at < data.length; at += RAW_BYTES) {
	const bytes = data.subarray(at, at + RAW_BYTES);
	const writer = codecs[0]!;
	writer.raw.set(bytes);
	const size = writer.compress(bytes.length);
	const block = writer.frame.slice(FRAME_HEAD, FRAME_HEAD + size);
	blocks.push(block);
	for (const codec of codecs) {
		codec.raw.fill(0);
		codec.frame.set(block, FRAME_HEAD);
		assert.equal(codec.decompress(size), bytes.length);
		assert.ok(bytes.equals(codec.raw.subarray(0, bytes.length)));
	}
}

// Balance the order. Time only unpacking of the same blocks in each module.
const samples: number[][] = [[], []];
for (const index of [0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0]) {
	const codec = codecs[index]!;
	let ms = 0;
	for (const block of blocks) {
		codec.frame.set(block, FRAME_HEAD);
		const start = performance.now();
		for (let i = 0; i < 8; i++) codec.decompress(block.length);
		ms += (performance.now() - start) / 8;
	}
	samples[index]!.push(ms);
}
const medianMs = samples.map(times => {
	const sorted = times.toSorted((a, b) => a - b);
	return (sorted[2]! + sorted[3]!) / 2;
});
console.log(JSON.stringify({ bytes: data.length, blocks: blocks.length, medianMs, samples }));
