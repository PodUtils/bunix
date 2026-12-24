// SPDX-License-Identifier: 0BSD
// An upgrade: the disk of the old Linux is only read, and the recipe of the
// new one is what the old one is today.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { MachineRecord } from "../../src/machines.ts";
import { OldDisk } from "../../src/old-disk.ts";
import type { Release } from "../../src/release.ts";
import { newerRecipe } from "../../src/setup/upgrade.ts";

function disk(size = 64 * 1024) {
	const bytes = Uint8Array.from({ length: size }, (_, i) => i * 7 + (i >> 8) & 255);
	const d = new OldDisk({ size, read: (off, views) => { for (const v of views) { v.set(bytes.subarray(off, off + v.length)); off += v.length; } }, close() {} });
	return { d, bytes, get: async (off: number, n: number) => { const v = new Uint8Array(n); await d.read(off, [v]); return v; } };
}

test("a closed old disk is empty, and nobody can write to it", async () => {
	const { d, get, bytes } = disk();
	assert.ok((await get(0, 8192)).every((x) => x === 0));
	await assert.rejects(d.write(0, [new Uint8Array(512)]), /nobody opened/);
	d.open = true;
	assert.deepEqual(await get(512, 9000), bytes.slice(512, 9512));
});

test("what Linux writes to the old disk is there for Linux, and never on the drive", async () => {
	const { d, get, bytes } = disk(), before = bytes.slice(), want = bytes.slice();
	d.open = true;
	let seed = 1;
	const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
	for (let i = 0; i < 300; i++) {
		const off = random(120) * 512, n = Math.min(bytes.length - off, (1 + random(20)) * 512), v = new Uint8Array(n).fill(i), cut = random(n / 512) * 512;
		await d.write(off, cut ? [v.subarray(0, cut), v.subarray(cut)] : [v]);
		want.set(v, off);
		const from = random(120) * 512, m = Math.min(bytes.length - from, 6000);
		assert.deepEqual(await get(from, m), want.slice(from, from + m), `round ${i}`);
	}
	assert.deepEqual(bytes, before, "the drive");
});

test("the new Linux gets what the old one has today, and the page says what is gone", () => {
	const f = { needs: [] }, release = { systems: { debian: { features: { python: f, node: f } } } } as unknown as Release;
	const r = { system: "debian", features: ["python", "old-tool"], title: "Work", memoryMiB: 1024, recipe: { settings: { name: "Anna", language: "de-DE", zone: "Europe/Berlin" } } } as unknown as MachineRecord;
	const { recipe, gone } = newerRecipe(r, release);
	assert.deepEqual([recipe.features, gone], [["python"], ["old-tool"]]);
	assert.deepEqual(recipe.settings, { name: "Anna", title: "Work", language: "de-DE", keyboard: "us", zone: "Europe/Berlin", memoryMiB: 1024, diskGiB: null });
	assert.equal(newerRecipe({ ...r, recipe: undefined, title: undefined } as MachineRecord, release).recipe.settings.zone, "Etc/UTC");
});
