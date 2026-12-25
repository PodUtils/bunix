// SPDX-License-Identifier: 0BSD
// Linux never starts on a part of a layer. The line and the drive are cut at
// each step: then openImages() ends with "layer-missing" or with the fault of
// the drive, and the next start with a good line has every byte.

import "./sdk.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { CHUNK } from "../src/chunkstore.ts";
import { Codec } from "../src/codec.ts";
import { codeOf } from "../src/codes.ts";
import { CachedImage, CHUNK_HASH } from "../src/image.ts";
import type { VmConfig } from "../src/vm-config.ts";
import { codecWasm, MemDir, rng } from "./util.ts";

// It uses the SDK, and only now Node knows where that is.
const { openImages } = await import("../src/vm-disks.ts");

const wasm = codecWasm(), sha = (b: Uint8Array) => createHash("sha256").update(b).digest();
const CHUNKS = 5, sizes = [3 * CHUNK, CHUNK, (CHUNKS - 1) * CHUNK + 4096];
const data = sizes.map((n, i) => { const r = rng(i + 1), b = new Uint8Array(n); for (let k = 0; k < n; k += 97) b[k] = r() * 256; return b; });
const parts = data.map((b, i) => {
	const hashes = new Uint8Array(Math.ceil(b.length / CHUNK) * CHUNK_HASH);
	for (let c = 0; c * CHUNK < b.length; c++) hashes.set(sha(b.subarray(c * CHUNK, (c + 1) * CHUNK)).subarray(0, CHUNK_HASH), c * CHUNK_HASH);
	return { sha256: sha(b).toString("hex"), size: b.length, hashes, dir: String(i) };
});

/** `bad`: what the line does with the bytes of an image. Nothing: they come. */
type Line = (which: number, chunk: number) => "" | "refused" | "cut" | "wrong";
function start(t: TestContext, drive: MemDir[], line: Line = () => "", layerMs = 60) {
	const open = CachedImage.open.bind(CachedImage);
	t.mock.method(CachedImage, "open", (o: Parameters<typeof open>[0]) => open({ ...o, dir: drive[parts.findIndex((p) => p.sha256 === o.id.sha256)]! }));
	const there = Object.getOwnPropertyDescriptor(navigator, "storage");
	Object.defineProperty(navigator, "storage", { configurable: true, value: { getDirectory: async () => ({ getDirectoryHandle: async () => ({}) }) } });
	const asked = [0, 0, 0], imageSource = (_: unknown, i: number) => ({ piece: CHUNK, async read(from: number, to: number) {
		asked[i]!++;
		const does = line(i, from / CHUNK), b = data[i]!.slice(from, to);
		if (does === "refused") throw new Error("503");
		if (does === "wrong") b[1]! ^= 1;
		return new Blob([does === "cut" ? b.subarray(0, b.length / 2) : b]).stream();
	} });
	return openImages({ image: parts[0], layers: parts.slice(1), layerMs } as unknown as VmConfig, { imageSource }, new Codec(wasm), () => {}).then((images) => ({ images, asked })).finally(() => {
		t.mock.restoreAll();
		if (there) Object.defineProperty(navigator, "storage", there);
		else Reflect.deleteProperty(navigator, "storage");
	});
}
const drives = (seed = 1): MemDir[] => parts.map((_, i) => new MemDir(rng(seed * 10 + i)));

/** All bytes of the layers, and nobody asks the line for them. */
async function whole({ images, asked }: Awaited<ReturnType<typeof start>>, why: string): Promise<void> {
	const before = [...asked];
	for (const i of [1, 2]) {
		const v = new Uint8Array(sizes[i]!);
		assert.ok(images[i]!.store.complete, `${why}: layer ${i} is not whole`);
		await images[i]!.read(0, [v]);
		assert.ok(Buffer.from(v.buffer).equals(data[i]!), `${why}: layer ${i} has other bytes`);
	}
	assert.deepEqual(asked.slice(1), before.slice(1), `${why}: a layer needed the line later`);
	for (const im of images) im.close();
}

test("a start gets the layers whole, and of the image only what somebody reads", async (t) => {
	const d = drives(), first = await start(t, d);
	assert.equal(first.asked[0], 0, "the image waits");
	await whole(first, "the first start");
	const next = await start(t, d, () => "refused");
	assert.deepEqual(next.asked, [0, 0, 0], "the next start needs no line");
	await whole(next, "the next start");
});

test("the line is cut at each piece of a layer: nothing starts, and the next start has all", async (t) => {
	for (const how of ["refused", "cut", "wrong"] as const) for (let c = 0; c < CHUNKS; c++) {
		const d = drives(c + 2), why = `${how} at ${c}`;
		await assert.rejects(start(t, d, (i, at) => (i === 2 && at === c ? how : "")), { code: "layer-missing", detail: parts[2]!.sha256 }, why);
		const next = await start(t, d);
		assert.ok(next.asked[2]! <= 2, `${why}: it loads only what is missing, not ${next.asked[2]} pieces`);
		await whole(next, why);
	}
	const none = drives(99);
	await assert.rejects(start(t, none, (i) => (i ? "refused" : "")), { code: "layer-missing", detail: `${parts[1]!.sha256} ${parts[2]!.sha256}` }, "both are named");
});

test("the save is cut at each write to the drive: nothing starts on a part, also after a power cut", async (t) => {
	let cuts = 0;
	for (const kill of [true, false]) for (let fuse = 0; ; fuse++) {
		const d = drives(fuse + 200), why = `write ${fuse}, ${kill ? "the browser" : "the power"} ends`;
		d[2]!.fuse = fuse;
		const got = await start(t, d).then((x) => x, (e: unknown) => e as Error);
		// What openImages() gives to Linux is whole, whatever the drive did.
		if (!(got instanceof Error)) {
			const done = d[2]!.fuse > 0;
			await whole(got, why);
			if (done) break;
			continue;
		}
		cuts++;
		d[2]!.crash(kill);
		// A drive that had a fault gets some tries.
		await whole(await start(t, d, undefined, 5000), why);
	}
	assert.ok(cuts > 10, `${cuts} cuts`);
});

test("a full drive does not start Linux on a layer that is only in memory", async (t) => {
	const d = drives(7);
	d[2]!.full = true;
	assert.notEqual(codeOf(await start(t, d).then(() => null, (e: unknown) => e)), "unknown");
	d[2]!.full = false;
	await whole(await start(t, d), "with room again");
});

test("a layer that is damaged on the drive comes again", async (t) => {
	const d = drives(8);
	await whole(await start(t, d), "first");
	for (const [name] of d[2]!.files) if (d[2]!.bytes(name).length > CHUNK) d[2]!.bytes(name)[CHUNK + 5]! ^= 1;
	const again = await start(t, d), v = new Uint8Array(sizes[2]!);
	await again.images[2]!.read(0, [v]);
	assert.ok(Buffer.from(v.buffer).equals(data[2]!));
	for (const im of again.images) im.close();
});
