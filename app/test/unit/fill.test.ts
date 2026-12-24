// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { CHUNK } from "../../../mem/src/chunkstore.ts";
import { Codec } from "../../../mem/src/codec.ts";
import { CachedImage, CHUNK_HASH } from "../../../mem/src/image.ts";
import { codecWasm, MemDir } from "../../../mem/test/util.ts";
import { fill } from "../../src/setup/fill.ts";

const wasm = codecWasm(), PIECE = 1048576, data = new Uint8Array(randomBytes(9 * PIECE + 4096 * 7));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest(), hashes = new Uint8Array(Math.ceil(data.length / CHUNK) * CHUNK_HASH);
for (let c = 0; c * CHUNK < data.length; c++) hashes.set(sha(data.subarray(c * CHUNK, (c + 1) * CHUNK)).subarray(0, CHUNK_HASH), c * CHUNK_HASH);

/** A visit: it opens the store, and fills it until `cut` pieces came. The result is the pieces that it asked for. */
async function visit(dir: MemDir, cut = Infinity, wrong = false, first?: number): Promise<{ asked: number[]; error: unknown; complete: boolean }> {
	const asked: number[] = [];
	const im = await CachedImage.open({
		id: { sha256: sha(data).toString("hex"), size: data.length }, hashes, dir, codec: new Codec(wasm), idleMs: 30, waitMs: 3000,
		source: { piece: PIECE, read: async (from, to) => {
			if (asked.length >= cut) throw new TypeError("Failed to fetch");
			asked.push(from / PIECE);
			const b = data.slice(from, to);
			if (wrong) b[5]! ^= 1;
			return new Response(b).body!;
		} },
	} as Parameters<typeof CachedImage.open>[0]);
	const error = await fill(im, { piece: PIECE, first, on: () => {}, why: () => null }).then(() => null, (e: unknown) => e), { complete } = im.store;
	im.close();
	return { asked, error, complete };
}

test("a load that was cut goes on with what is missing, and then the image is complete", async () => {
	const dir = new MemDir(), one = await visit(dir, 4), two = await visit(dir);
	assert.deepEqual([one.asked.length, one.complete, (one.error as { code?: string }).code], [4, false, "content-offline"]);
	assert.deepEqual([two.error, two.complete, two.asked.length], [null, true, 6], "only the other pieces come, and the older chunks were compared");
	const three = await visit(dir);
	assert.deepEqual([three.error, three.complete, three.asked], [null, true, []]);
});

test("an image that is here, and that nobody has compared to its end, is complete without a line", async () => {
	const dir = new MemDir();
	await visit(dir, 9);
	await visit(dir, 1);
	assert.deepEqual(await visit(dir, 0), { asked: [], error: null, complete: true });
});

test("wrong bytes of the site are said as such", async () => {
	const x = await visit(new MemDir(), Infinity, true);
	assert.deepEqual([(x.error as { code?: string }).code, x.complete], ["content-damaged", false]);
});

test("the first bytes and the last piece come alone, and a later load gets only the others", async () => {
	const dir = new MemDir(), one = await visit(dir, Infinity, false, 3 * PIECE - 5), two = await visit(dir);
	assert.deepEqual([one.error, one.complete, one.asked.sort()], [null, false, [0, 1, 2, 9]]);
	assert.deepEqual([two.error, two.complete, two.asked.length], [null, true, 6]);
});
