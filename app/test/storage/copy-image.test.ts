// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { digestOf } from "../../src/release.ts";
import { copyImage, keepCopyImage } from "../../src/share/copy-image.ts";
import { machine } from "./copy-fixture.ts";

test("a folder carries a verified image and preserves an unrelated or damaged file", async () => {
	const m = await machine();
	try {
		const dir = await m.parent.getDirectoryHandle("copy"), bytes = new Uint8Array((1 << 20) + 19).fill(7), digest = await digestOf(bytes);
		const names = () => [...m.folder.files.keys()];
		const foreign = `system-1-${digest}-${crypto.randomUUID()}.erofs`;
		m.folder.files.set(foreign, new File(["keep me"], foreign));
		let reads = 0;
		const image = { size: bytes.length, read(at: number, views: Uint8Array[]) {
			reads++;
			for (const b of views) {
				b.set(bytes.subarray(at, at + b.length));
				at += b.length;
			}
		} };
		const signal = new AbortController().signal;
		assert.equal(await keepCopyImage(dir, digest, image, signal), bytes.length);
		assert.equal(reads, 2);
		const first = await copyImage(dir, digest);
		assert.ok(first);
		assert.deepEqual(new Uint8Array(await first.arrayBuffer()), bytes);
		assert.equal(await keepCopyImage(dir, digest, image, signal), 0);
		assert.equal(reads, 2, "the verified image is reused");

		m.folder.files.set(first.name, new File([new Uint8Array(bytes.length)], first.name, { lastModified: first.lastModified }));
		assert.equal(await copyImage(dir, digest), null);
		assert.equal(await keepCopyImage(dir, digest, image, signal), bytes.length);
		const repaired = await copyImage(dir, digest);
		assert.ok(repaired && repaired.name !== first.name);
		assert.equal(await m.folder.files.get(foreign)?.text(), "keep me");
		assert.equal(names().length, 3);
	} finally {
		m.device.close();
	}
});
