// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, dataOf } from "../history.ts";
import { ModelDir } from "../model.ts";
import { random } from "../random.ts";

const phases = ["body write", "body flush", "body read", "header write", "header flush", "header read"] as const;
for (const cut of ["kill", "power", "retry"]) {
	for (const phase of phases) test(`${cut} after checkpoint ${phase}`, async t => {
		const dir = new ModelDir();
		const disk = await SegDisk.open(dir.mount(), { create: true });
		t.after(() => disk.close());
		await disk.format({ size: 64 * BLOCK });
		await disk.write(0, [dataOf(1, 0, 4)]);
		await disk.keeper.checkpoint();
		const expected = dataOf(2, 1, 1);
		await disk.write(BLOCK, [expected]);
		await disk.flush();

		const { files, ckpt } = disk.keeper;
		const index = 1 - ckpt.slot, file = files.ckpts[index]!;
		let header = false, reached = false;
		function interrupt(name: string): void {
			if (name !== phase) return;
			reached = true;
			if (cut === "kill") dir.kill();
			if (cut === "power") dir.powerCut(random(811));
			throw new Error("checkpoint interrupted");
		}
		files.ckpts[index] = {
			...file,
			write(buf, opts) {
				const n = file.write(buf, opts);
				header = opts.at === 0;
				interrupt(header ? "header write" : "body write");
				return n;
			},
			flush() {
				file.flush();
				interrupt(header ? "header flush" : "body flush");
			},
			read(buf, opts) {
				const n = file.read(buf, opts);
				interrupt(opts.at === 0 ? "header read" : "body read");
				return n;
			},
		};
		await assert.rejects(disk.keeper.checkpoint(), /checkpoint interrupted/);
		assert.ok(reached);
		files.ckpts[index] = file;
		if (cut === "retry") {
			await disk.keeper.checkpoint();
			dir.powerCut(random(337));
		}
		disk.close();
		const next = await SegDisk.open(dir.mount());
		t.after(() => next.close());
		const got = new Uint8Array(4 * BLOCK);
		await next.read(0, [got]);
		const whole = dataOf(1, 0, 4);
		whole.set(expected, BLOCK);
		assert.deepEqual(got, whole);
	});
}
