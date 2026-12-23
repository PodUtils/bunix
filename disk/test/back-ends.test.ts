// SPDX-License-Identifier: 0BSD
// The disk on plain files, the device, and images. The OPFS back end has its
// tests in a browser (test/browser).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SegDevice } from "../src/device.ts";
import { SegDisk } from "../src/disk.ts";
import { exportDisk, importDisk } from "../src/image.ts";
import { openDisk } from "../src/home.ts";
import { nodeFiles } from "../src/node-files.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const BLOCK = 4096, SIZE = 24 * 1048576;

/** Random content: half of each block compresses. */
function fill(r: () => number, n: number): Uint8Array {
	const b = new Uint8Array(n);
	for (let at = 0; at < n; at += BLOCK) for (let i = 0; i < BLOCK / 2; i++) b[at + i] = r() * 256;
	return b;
}

async function work(d: SegDisk, flat: Uint8Array, r: () => number, steps: number): Promise<void> {
	const blocks = flat.length / BLOCK;
	for (let i = 0; i < steps; i++) {
		const n = 1 + Math.floor(r() * 40), first = Math.floor(r() * (blocks - n)), at = first * BLOCK;
		if (r() < 0.2) {
			await d.discard(at, n * BLOCK);
			flat.fill(0, at, at + n * BLOCK);
		} else {
			const b = fill(r, n * BLOCK);
			await d.write(at, [b]);
			flat.set(b, at);
		}
		if (r() < 0.1) await d.flush();
		if (r() < 0.05) await d.maintain(true);
	}
}

async function same(d: SegDisk, flat: Uint8Array): Promise<void> {
	const b = new Uint8Array(flat.length);
	for (let at = 0; at < b.length; at += 524288) await d.read(at, [b.subarray(at, at + 524288)]);
	const bad = [];
	for (let at = 0; at < b.length; at += BLOCK) if (Buffer.compare(b.subarray(at, at + BLOCK), flat.subarray(at, at + BLOCK))) bad.push(at / BLOCK);
	assert.equal(bad.join(" "), "", "blocks with different content");
}

const pieces = (b: Uint8Array, n: number) => new ReadableStream<Uint8Array>({
	start(c) {
		for (let i = 0; i < b.length; i += n) c.enqueue(b.subarray(i, i + n));
		c.close();
	},
});

test("plain files: content, a second opener, a restart, and space after a discard", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-disk-")), r = random(7), flat = new Uint8Array(SIZE);
	try {
		const o = { waitMs: 0, batch: 8 }, d = await SegDisk.open(nodeFiles(dir), { ...o, create: true });
		await d.format({ size: SIZE, segment: 1048576 });
		await work(d, flat, r, 400);
		await same(d, flat);
		await assert.rejects(SegDisk.open(nodeFiles(dir), o), { name: "DiskInUseError" });
		await d.stop();
		const again = await SegDisk.open(nodeFiles(dir), o);
		assert.equal(again.recovery!.records, 0, "a clean stop leaves nothing to replay");
		await same(again, flat);
		await again.discard(0, SIZE);
		await again.flush();
		while (await again.maintain(true));
		const left = readdirSync(dir).filter((n) => n.startsWith("seg-")).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
		assert.ok(left <= 2 * 1048576, `${left} bytes stay after a discard of the whole disk`);
		await again.stop();
	} finally {
		rmSync(dir, { recursive: true });
	}
});

for (const format of ["raw", "pack"] as const) {
	test(`image: export (${format}) during writes, and import`, async () => {
		const r = random(11), flat = new Uint8Array(SIZE), dir = new ModelDir();
		const d = await SegDisk.open(dir.mount(), { batch: 4, create: true });
		await d.format({ size: SIZE, segment: 1048576, identity: "a disk" });
		await work(d, flat, r, 300);
		const at = flat.slice(), reader = exportDisk(d, { format }).getReader(), parts: Uint8Array[] = [];
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			parts.push(value);
			await work(d, flat, r, 6);
		}
		assert.equal(d.keeper.holds, 0);
		await same(d, flat);
		const image = new Uint8Array(Buffer.concat(parts));
		if (format === "raw") assert.equal(Buffer.compare(image, at), 0, "the image is different");
		else assert.ok(image.length < SIZE * 0.6, `${image.length} bytes`);
		const e = await SegDisk.open(new ModelDir().mount(), { create: true });
		await importDisk(e, pieces(image, 10007), { segment: 1048576, ...(format === "raw" ? { size: SIZE } : {}) });
		assert.equal(e.size, SIZE);
		if (format === "pack") assert.equal(e.super.identity, "a disk");
		await same(e, at);
		// An image with an error gives no disk.
		for (const bad of [image.slice(0, image.length - 5000), image.map((b, i) => (i === image.length >> 1 ? b ^ 1 : b))]) {
			if (format === "raw") break;
			const m = new ModelDir(), x = await SegDisk.open(m.mount(), { create: true });
			await assert.rejects(importDisk(x, pieces(bad, 65536)), { name: "CorruptDiskError" });
			x.close();
			await assert.rejects(SegDisk.open(m.mount(), {}), { name: "NoDiskError", state: "partial" });
		}
	});
}

test("an export that stops early lets the segments go", async () => {
	const d = await SegDisk.open(new ModelDir().mount(), { create: true });
	await d.format({ size: SIZE, segment: 1048576 });
	await work(d, new Uint8Array(SIZE), random(3), 100);
	const reader = exportDisk(d).getReader();
	await reader.read();
	await reader.cancel();
	assert.equal(d.keeper.holds, 0);
});

test("device: flush numbers, a snapshot state, and growth", async () => {
	const dir = new ModelDir(), spec = { machine: "x", size: SIZE, identity: "id", segment: 1048576 };
	const { disk, fresh } = await openDisk(dir.home(), { ...spec, create: true }), v = new SegDevice(disk);
	assert.ok(fresh);
	let seen = false;
	v.whenFlushed(0).then(() => { seen = true; });
	const g = v.snapshotState().gen;
	await v.write(0, [fill(random(1), BLOCK)]);
	const one = v.snapshotState().gen;
	assert.ok(one > g);
	await v.write(0, [fill(random(1), BLOCK)]);
	assert.equal(v.snapshotState().gen, one);
	assert.equal(seen, false);
	await v.flush();
	await v.whenFlushed(0);
	assert.ok(seen);
	assert.equal(v.snapshotSeal().state.gen, one);
	await v.write(0, [fill(random(1), BLOCK)]);
	assert.ok(v.snapshotState().gen > one);
	await v.stop();
	const again = await openDisk(dir.home(), { ...spec, size: 2 * SIZE });
	assert.equal(again.fresh, false);
	assert.equal(again.disk.size, 2 * SIZE);
	const b = new Uint8Array(BLOCK);
	await again.disk.read(0, [b]);
	assert.equal(Buffer.compare(b, fill(random(1), BLOCK)), 0);
	again.disk.close();
});
