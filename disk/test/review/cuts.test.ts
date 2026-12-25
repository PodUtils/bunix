// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SyncFile } from "../../src/backend.ts";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";

const stages = ["write body", "flush body", "read body", "write header", "flush header", "read header"];

for (const [index, stop] of stages.entries()) {
	for (const cut of ["kill", "power"]) test(cut + " before " + stop, async t => {
		const dir = new ModelDir(), disk = await SegDisk.open(dir.mount(), { create: true });
		t.after(() => disk.close());
		await disk.format({ size: 32 * BLOCK, segment: 256 * 1024 });
		const before = dataOf(1, 0, 32), expected = before.slice();
		await disk.write(0, [before]);
		await disk.flush();
		await disk.keeper.checkpoint();
		const change = dataOf(2, 5, 3);
		expected.set(change, 5 * BLOCK);
		await disk.write(5 * BLOCK, [change]);
		await disk.flush();

		const { keeper } = disk, slot = 1 - keeper.ckpt.slot;
		const file = keeper.files.ckpts[slot]!;
		const seen: string[] = [];
		const interrupt = new Error("checkpoint interrupted");
		function visit(stage: string): void {
			if (seen.at(-1) !== stage) seen.push(stage);
			if (stage === stop) throw interrupt;
		}
		let header = false;
		const held: SyncFile = {
			...file,
			read(buf, opts) {
				visit(opts.at ? "read body" : "read header");
				return file.read(buf, opts);
			},
			write(buf, opts) {
				header = opts.at === 0;
				visit(header ? "write header" : "write body");
				return file.write(buf, opts);
			},
			flush() {
				visit(header ? "flush header" : "flush body");
				file.flush();
			},
		};
		keeper.files.ckpts[slot] = held;
		await assert.rejects(keeper.checkpoint(), e => e === interrupt);
		assert.deepEqual(seen, stages.slice(0, index + 1));
		if (cut === "kill") dir.kill();
		else dir.powerCut(() => 0.99);
		disk.close();
		const next = await SegDisk.open(dir.mount());
		t.after(() => next.close());
		const actual = new Uint8Array(expected.length);
		await next.read(0, [actual]);
		assert.deepEqual(actual, expected);
	});
}
