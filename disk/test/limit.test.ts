// SPDX-License-Identifier: 0BSD
// The limit of the user: the files never pass it, the room for the guest is
// honest, and nothing is lost when the limit changes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import type { DiskEvent } from "../src/keeper.ts";
import { Limit, roomOf } from "../src/limit.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir } from "./model.ts";
import { random } from "./random.ts";

const K = 1024, SEGMENT = 1024 * K, BLOCKS = 16384, OPTS: DiskOptions = { batch: 4, waitMs: 0, maxOpen: 16 };

/** A change number whose data does not compress, near n. */
const dense = (n: number): number => {
	let op = n * 64 + 1;
	while (Math.imul(op, 0x9e3779b1) >= 0) op++;
	return op;
};

async function limited(bytes: number, o: DiskOptions = {}): Promise<{ dir: ModelDir; d: SegDisk; limit: Limit; states: string[] }> {
	const dir = new ModelDir(), limit = new Limit(bytes), states: string[] = [];
	const onEvent = (e: DiskEvent) => {
		states.push(e.type === "space" ? e.state : String(e.error));
		o.onEvent?.(e);
	};
	const d = await SegDisk.open(limit.files(dir.mount()), { ...OPTS, ...o, onEvent, create: true });
	await d.format({ size: BLOCKS * BLOCK, segment: SEGMENT });
	return { dir, d, limit, states };
}

for (const [what, blocks] of [["single blocks", 1], ["whole clusters", 16]] as const) {
	test(`a guest that stays in its room never waits: ${what}, a full disk, then many overwrites`, async () => {
		// The buffers of the log have a fixed size, so the limit must be some times larger than they are.
		const top = 48 * K * K, { dir, d, limit, states } = await limited(top), r = random(blocks), now = new Map<number, number>();
		let op = 0, most = 0;
		const put = async (at: number) => {
			const n = dense(++op);
			await d.write(at * BLOCK, [dataOf(n, at, blocks)]);
			for (let b = at; b < at + blocks; b++) now.set(b, n);
			most = Math.max(most, dir.bytes);
			assert.equal(limit.used, dir.bytes, "the count of the limit");
			if (op % 64 === 0) await d.maintain(op % 256 === 0);
		};
		const places = Array.from({ length: BLOCKS / blocks }, (_, i) => i * blocks).sort(() => r() - 0.5);
		while (roomOf(d, top) >= blocks * BLOCK && places.length) await put(places.pop()!);
		const filled = now.size * BLOCK;
		assert.ok(filled > top * 0.5, `${filled} bytes in a limit of ${top}`);
		const used = [...now.keys()].filter((b) => b % blocks === 0);
		for (let i = 0; i < 3 * used.length; i++) await put(used[Math.floor(r() * used.length)]!);
		await d.flush();
		assert.ok(most <= top, `${most} bytes`);
		assert.ok(!states.includes("stalled"), states.join(" "));
		const b = new Uint8Array(BLOCK);
		for (const [at, n] of now) {
			await d.read(at * BLOCK, [b]);
			assert.ok(changesIn(b, at).every((x) => x === n), `block ${at}`);
		}
	});
}

test("a lower limit refuses only growth; a higher one lets the writes go on", async () => {
	const reports: DiskEvent[] = [];
	const { d, limit, states } = await limited(Infinity, { onEvent: (e) => reports.push(e), delay: () => new Promise((r) => setTimeout(r, 2)) });
	for (let b = 0; b < 2048; b += 16) await d.write(b * BLOCK, [dataOf(dense(1), b, 16)]);
	await d.flush();
	assert.equal(roomOf(d, Infinity), Infinity);
	limit.bytes = limit.used - 2 * SEGMENT;
	assert.equal(roomOf(d, limit.bytes), 0);
	// The head has its full length, so this fits.
	await d.write(0, [dataOf(dense(2), 0, 1)]);
	await d.flush();
	let done = false;
	const work = (async () => {
		for (let b = 2048; b < 4096; b += 16) await d.write(b * BLOCK, [dataOf(dense(3), b, 16)]);
		await d.flush();
		done = true;
	})();
	while (!states.includes("stalled")) await new Promise((r) => setTimeout(r, 2));
	assert.equal(done, false);
	assert.ok(reports.some((e) => e.type === "space" && e.state === "stalled" && e.limit));
	limit.bytes = Infinity;
	d.retry();
	await work;
	const b = new Uint8Array(BLOCK);
	for (let at = 0; at < 4096; at++) {
		await d.read(at * BLOCK, [b]);
		assert.ok(changesIn(b, at).every((x) => x === (at < 1 ? dense(2) : at < 2048 ? dense(1) : dense(3))), `block ${at}`);
	}
	assert.equal(d.failed, null);
});

test("files that nobody opened count too, and a removed directory does not", async () => {
	const dir = new ModelDir(), limit = new Limit(), home = limit.home(dir.home());
	for (const [d, n] of [["a", 3], ["b", 5]] as const) for (let i = 0; i < n; i++) {
		const f = await (await dir.home().dir(d, true)).open(`f${i}`, true);
		f.truncate(1000 * (i + 1));
		f.close();
	}
	const f = await (await home.dir("a", false)).open("f2", false);
	f.write(new Uint8Array(10), { at: 2995 });
	await limit.count(home);
	assert.equal(limit.used, dir.bytes);
	await home.removeDir("b");
	assert.equal(limit.used, dir.bytes);
	limit.bytes = 100;
	assert.throws(() => f.truncate(3006), { name: "QuotaExceededError" });
	f.write(new Uint8Array(10), { at: 0 });
	f.truncate(5);
	assert.equal(limit.used, dir.bytes);
});
