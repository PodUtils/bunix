// SPDX-License-Identifier: 0BSD
// The parts of the storage choices that need no browser.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CopyKeeper } from "../../src/copy-keeper.ts";
import { GuestSpace, NO_LIMIT } from "../../src/guest-space.ts";
import { diskOf, driveOf, forChanges, leastDrive, memoryAdvice, memoryChoices, memoryOf } from "../../src/limits.ts";
import { folderName } from "../../src/storage-page.ts";

const MiB = 1048576;

test("memory: what a PC can have", () => {
	assert.deepEqual([256, 512, 1024, 1536, 3072].map((n) => memoryAdvice(n, 512, 4)), ["tight", "good", "good", "much", "too-much"]);
	assert.equal(memoryAdvice(3072, 512), "good", "nobody knows what the PC has");
	assert.deepEqual(memoryChoices(512, 512, 4), [256, 512, 768, 1024, 1536, 2048]);
	assert.ok(memoryChoices(512, 3000, 4).includes(3000), "the size of now is always there");
	assert.deepEqual(["256", " 700 MB", "255", "4000", "abc", ""].map(memoryOf), [256, 704, null, null, null, null]);
});

test("the drive: a limit is never less than what is in use", () => {
	const u = { changes: 900 * MiB, image: 216 * MiB, imageAll: 216 * MiB, memory: 80 * MiB, memoryAll: 512 * MiB };
	assert.equal(leastDrive(u, 0), 1.5);
	assert.ok(leastDrive(u, 2000 * MiB) * 1024 * MiB >= 2000 * MiB + u.imageAll + u.memoryAll);
	assert.equal(forChanges(2048, u), (2048 - 216 - 512) * MiB);
	assert.equal(forChanges(100, u), 0);
	assert.deepEqual([driveOf("2,5", 1.5), driveOf("1", 1.5), driveOf("x", 1.5), driveOf("300", 1.5)], [2560, null, null, null]);
	assert.deepEqual([diskOf("64", 32), diskOf("16", 32), diskOf("40.5", 32)], [64, null, null]);
});

test("the names of folders in Linux", () => {
	const f = (name: string) => ({ id: name, name, readOnly: false });
	assert.deepEqual([folderName("Work", []), folderName("Work", [f("Work")]), folderName("Work", [f("Work"), f("Work 2")]), folderName("..", []), folderName("a/b,c", [])], ["Work", "Work 2", "Work 3", "_", "a_b_c"]);
});

test("the guest hears of its room: at once after much work, never two messages at a time, again after a failure", async () => {
	let room = 1000 * MiB, works = true, now = 0, most = 0;
	const told: number[] = [], states: string[] = [];
	const g = new GuestSpace({ room: () => room, onState: (s) => states.push(s), tell: async (n) => {
		most = Math.max(most, ++now);
		await new Promise((f) => setImmediate(f));
		now--;
		if (works) told.push(n);
		return works;
	} });
	await g.look();
	await g.look();
	assert.deepEqual(told, [1000 * MiB], "the same number is not told again");
	room -= 200 * MiB;
	for (let i = 0; i < 200; i++) g.moved(MiB);
	await g.look();
	await g.look();
	assert.equal(told.at(-1), 800 * MiB, "it did not wait for the next second");
	assert.equal(most, 1);
	works = false;
	room = 0;
	g.moved(1);
	await g.look();
	works = true;
	await g.look();
	assert.equal(told.at(-1), 0);
	for (const n of [500_000, 0, 1000]) {
		room = n;
		await g.look();
		assert.equal(told.at(-1), n, "a small change from 0 or to 0");
	}
	room = Infinity;
	await g.look();
	assert.equal(told.at(-1), NO_LIMIT);
	assert.ok(String(NO_LIMIT).length <= 15, "the guest takes no longer number");
	assert.deepEqual(states, ["reached", "ok"]);
	g.again();
	await g.look();
	assert.equal(told.at(-1), NO_LIMIT);
	assert.equal(told.length, 8, "a new guest hears it again");
});

test("the copy: after quiet time, in long work at times, and not soon after an error", async () => {
	let now = 0, writes = 0, fail = false;
	const runs: number[] = [];
	const k = new CopyKeeper(async () => {
		runs.push(now);
		if (fail) throw new Error("away");
	}, () => writes, { quiet: 20, least: 60, most: 600, retry: 100 }, () => now);
	const go = async (to: number, work = false) => {
		for (; now < to; now++) {
			if (work) writes++;
			k.look();
			await new Promise((f) => setImmediate(f));
		}
	};
	await go(100);
	assert.deepEqual(runs, [20], "the first copy, also without a write");
	writes++;
	await go(200);
	assert.equal(runs.length, 2, "one change, one copy");
	const [, second] = runs;
	assert.ok(second! >= 120 && second! <= 122, String(second));
	await go(2000, true);
	assert.ok(runs.length >= 4 && runs.length <= 6, `a guest that always writes: ${runs}`);
	fail = true;
	const n = runs.length;
	await go(2350);
	assert.ok(runs.length - n >= 2 && runs.length - n <= 4, `after errors: ${runs}`);
	fail = false;
	await k.now();
	const all = runs.length;
	await go(3000);
	assert.equal(runs.length, all, "nothing new, no copy");
});
