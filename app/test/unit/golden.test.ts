// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { SegDisk } from "../../../disk/src/disk.ts";
import { exportDisk } from "../../../disk/src/image.ts";
import { nodeFiles } from "../../../disk/src/node-files.ts";
import { codeOf } from "../../../mem/src/codes.ts";
import { GOLDEN_MAGIC, GoldenReader, PAGE, Taker } from "../../src/golden.ts";
import { checkPack } from "../../src/pack-check.ts";

const stream = (b: Uint8Array, piece = 1000) => {
	let at = 0;
	return new ReadableStream<Uint8Array>({ pull(c) { if (at >= b.length) return c.close(); c.enqueue(b.slice(at, at += piece)); } });
};
const page = (n: number) => new Uint8Array(PAGE).fill(n);

/** Pages 2, 3 and 7 of a memory of 10 pages. */
function golden(change: (mem: Uint8Array) => Uint8Array = (m) => m, disk = new Uint8Array(500).fill(9)): Uint8Array {
	const runs = new Uint8Array(Uint32Array.from([2, 2, 7, 1]).buffer);
	const mem = change(new Uint8Array(gzipSync(Buffer.concat([runs, page(12), page(13), page(17)]))));
	const head = new TextEncoder().encode(JSON.stringify({ meta: {}, image: "i", disk: { gen: 3, size: 1, bytes: disk.length }, memory: { runs: 2, pages: 3 } }));
	const first = new Uint8Array(12);
	first.set(new TextEncoder().encode(GOLDEN_MAGIC));
	new DataView(first.buffer).setUint32(8, head.length, true);
	return Buffer.concat([first, head, disk, mem]);
}

test("the pages go to their places, and the data of the kernel's file is cleared", async () => {
	for (const piece of [1, 7, 4096, 1e6]) {
		const g = await GoldenReader.open(stream(golden(), piece)), dst = new Uint8Array(10 * PAGE);
		const disk = new Uint8Array(await new Response(g.disk()).arrayBuffer());
		assert.deepEqual(disk, new Uint8Array(500).fill(9));
		// The start of the kernel wrote pages 0 to 4.
		dst.fill(99, 0, 5 * PAGE);
		await g.memory(dst, 4 * PAGE + 1);
		assert.deepEqual([...Array(10).keys()].map((p) => [...new Set(dst.subarray(p * PAGE, (p + 1) * PAGE))]), [[0], [0], [12], [13], [0], [0], [0], [17], [0], [0]]);
	}
});

test("a short or changed golden machine is found", async () => {
	const load = async (b: Uint8Array) => {
		const g = await GoldenReader.open(stream(b));
		await new Response(g.disk()).arrayBuffer();
		await g.memory(new Uint8Array(10 * PAGE), 0);
	};
	await load(golden());
	const whole = golden();
	await assert.rejects(load(whole.slice(0, whole.length - 20)));
	await assert.rejects(load(golden((m) => { m[m.length - 6]! ^= 1; return m; })), "the checksum at the end");
	await assert.rejects(load(golden((m) => { m[30]! ^= 1; return m; })));
	await assert.rejects(GoldenReader.open(stream(new TextEncoder().encode("<!doctype html> a page of text"))), /not a golden machine/);
	await assert.rejects(GoldenReader.open(stream(new Uint8Array(3))), /not complete/);
});

test("Taker gives exact counts over the borders of the pieces", async () => {
	const t = new Taker(stream(Uint8Array.from({ length: 5000 }, (_, i) => i & 255), 7));
	assert.deepEqual([...await t.bytes(3)], [0, 1, 2]);
	assert.equal((await new Response(t.section(4990)).arrayBuffer()).byteLength, 4990);
	assert.equal((await t.bytes(7)).length, 7);
	assert.equal(await t.some(1), null);
});

test("checkPack reads a saved machine to its end, and finds each changed byte", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pack-")), d = await SegDisk.open(nodeFiles(dir));
	await d.format({ size: 1 << 26, identity: "bunix image=x", segment: 1 << 20 });
	for (let i = 0; i < 40; i++) await d.write(i * 131072, [crypto.getRandomValues(new Uint8Array(4096)), new Uint8Array(4096).fill(i)]);
	await d.flush();
	const pack = new Uint8Array(await new Response(exportDisk(d)).arrayBuffer());
	await d.stop();
	rmSync(dir, { recursive: true });
	assert.equal((await checkPack(new Taker(stream(pack, 5000)))).identity, "bunix image=x");
	let found = 0;
	for (let i = 0; i < 200; i++) {
		const bad = pack.slice(), at = Math.floor(i / 200 * pack.length);
		bad[at]! ^= 1 << i % 8;
		// Between two records are up to 63 zero bytes that no reader uses.
		await checkPack(new Taker(stream(bad, 9999))).then(() => assert.equal(pack[at], 0, `byte ${at}`), (e) => { assert.equal(codeOf(e), "content-damaged"); found++; });
	}
	assert.ok(found > 180, `${found} of 200`);
	for (const n of [0, 10, 100, pack.length >> 1, pack.length - 64]) await assert.rejects(checkPack(new Taker(stream(pack.slice(0, n)))), { code: "content-damaged" });
});
