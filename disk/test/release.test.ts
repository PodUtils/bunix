// SPDX-License-Identifier: 0BSD
// Starts and stops with a chosen part of the work on the medium.

import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { test } from "node:test";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { BLOCK, CKPT, CLUSTER, segName } from "../src/format.ts";
import { ModelDir } from "./model.ts";

const segment = 192 * 1024;
const size = 128 * CLUSTER;
const full = () => Object.assign(new Error("host full"), { name: "QuotaExceededError" });
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function gate() {
	let open!: () => void;
	const wait = new Promise<void>((resolve) => { open = resolve; });
	return { open, wait };
}

async function format(dir: ModelDir, options: DiskOptions = {}) {
	const d = await SegDisk.open(dir.mount(), { batch: 8, ...options, create: true });
	await d.format({ size, segment });
	await d.store.segs.prepare();
	await turn();
	return d;
}

// For the default ModelDir only: 512-byte sectors, no hard-mode random draws.
// This fixture creates no new names after format. Iterate in durable-name order.
function cutKeeping(
	dir: ModelDir,
	keep: (name: string, sectorStart: number) => boolean,
) {
	const draws = [0, 0, 0.5]; // No pending names, middle persistence probability.
	for (const [name, file] of dir.files) {
		draws.push(0.99); // No independent file-length persistence for writes.
		for (const change of file.pending) {
			if ("size" in change) {
				draws.push(0.99); // Lose unsynced truncates and expansions.
				continue;
			}
			const end = change.at + change.data.length;
			for (let at = change.at; at < end; at += 512 - at % 512) {
				draws.push(keep(name, at - at % 512) ? 0 : 0.99);
			}
		}
	}
	let i = 0;
	dir.powerCut(() => {
		assert.ok(i < draws.length, "unexpected model random draw");
		return draws[i++]!;
	});
	assert.equal(i, draws.length);
}

test("a block shown as zero cannot return from a discarded branch", async () => {
	const dir = new ModelDir();
	const initial = await format(dir);
	for (let i = 0; i < 7; i++) await initial.discard(0, BLOCK, true);
	assert.equal(initial.store.log.pos, 448);
	await initial.stop();

	const a = await SegDisk.open(dir.mount(), { batch: 8 });
	const epoch = a.store.epoch;
	const head = segName(a.store.log.seg);
	const old = new Uint8Array(BLOCK).fill(17);
	await a.write(0, [old]);
	a.store.drain(a.store.log);
	cutKeeping(dir, (name, at) => name === head && at >= 512);

	const b = await SegDisk.open(dir.mount(), { batch: 8 });
	assert.equal(b.recovery!.records, 0);
	const first = new Uint8Array(BLOCK);
	await b.read(0, [first]);
	assert.deepEqual(first, new Uint8Array(BLOCK));

	b.store.epoch = epoch; // Force one possible newEpoch() outcome.
	await b.write(BLOCK, [new Uint8Array(BLOCK).fill(29)]);
	b.store.drain(b.store.log);
	cutKeeping(dir, (name, at) => name === head && at === 0);

	const c = await SegDisk.open(dir.mount(), { batch: 8 });
	const again = new Uint8Array(BLOCK);
	await c.read(0, [again]);
	assert.deepEqual(again, first);
	c.close();
});

test("stop releases extension handles before another writer can use the disk", async () => {
	const dir = new ModelDir();
	const initial = await format(dir, { batch: 2 });
	await initial.stop();
	const count = [...dir.files.keys()].filter((name) => name.startsWith("seg-")).length;
	assert.equal(count, 4, "fixture has one head and three spare segments");

	const acquired = gate(), release = gate();
	const be = dir.mount();
	const old = await SegDisk.open({
		...be,
		open: async (name, create) => {
			const file = await be.open(name, create);
			if (name === segName(count) && create) {
				acquired.open();
				await release.wait;
			}
			return file;
		},
	}, { batch: 8 });
	await acquired.wait;

	const reopenAndWrite = old.stop().then(async () => {
		const d = await SegDisk.open(dir.mount(), { batch: 8, waitMs: 0 });
		try {
			for (let i = 0; i < 24; i++) {
				await d.write(i * CLUSTER, [randomFillSync(new Uint8Array(CLUSTER))]);
			}
			await d.flush();
		} finally {
			d.close();
		}
	});
	// A fixed stop may still be waiting here. Let it complete in that case.
	const result = reopenAndWrite.then(() => null, (error: unknown) => error);
	await turn();
	release.open();
	assert.equal(await result, null);
});

test("recovery opens for reading when creating the spare checkpoint itself fails", async () => {
	const dir = new ModelDir();
	const initial = await format(dir);
	const data = new Uint8Array(BLOCK).fill(31);
	await initial.write(0, [data]);
	await initial.keeper.checkpoint();
	initial.keeper.secure();
	const missing = CKPT[1 - initial.keeper.ckpt.slot]!;
	initial.close();
	const be = dir.mount();
	await be.remove(missing);
	await be.syncNames();

	const d = await SegDisk.open({
		...be,
		open: async (name, create) => {
			if (create && name === missing) throw full();
			return be.open(name, create);
		},
	});
	const got = new Uint8Array(BLOCK);
	await d.read(0, [got]);
	assert.deepEqual(got, data);
	d.close();
});
