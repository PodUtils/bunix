// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const op of ["sync", "freeze", "exec", "resume", "stop"]) {
	test(`${op} with a pending guest write`, { timeout: 12000 }, async t => {
		const d = await savedDisk("main"), entries = [];
		const flush = async () => {
			entries.push(d.hold.on);
			await d.flush();
			return true;
		};
		const w = await bootWorker(t, d, { kernel: {
			sync: flush,
			async exec(file) {
				if (file === "/usr/bin/ps") return { exitCode: 0, stdout: "1 S init\n" };
				return flush();
			},
			async snapshot() {
				await flush();
				throw new DOMException("the save drive is full", "QuotaExceededError");
			},
		} });
		const before = d.snapshotState(), bytes = new Uint8Array(4096).fill(81);
		const write = d.write(0, [bytes]);
		await turn();
		assert.deepEqual(d.snapshotState(), before);
		const own = op === "resume" || op === "stop";
		const start = performance.now();
		const request = w.ask(own ? "exec" : op, own ? { file: "guest", args: ["--limit", "20", op], look: op === "resume" } : op === "exec" ? "/bin/true" : {});
		const reply = await request;
		const ms = Math.round(performance.now() - start);
		assert.equal(entries.length, 1);
		if (!own) assert.equal(entries[0], false, `release before ${op}`);
		if (op === "freeze") {
			assert.equal(reply.error?.code, "disk-full");
			assert.equal(w.vm.frozen, false);
		} else assert.equal(reply.value, true);
		await write;
		assert.equal(d.hold.on, false);
		if (op === "freeze") {
			// A failed save must let the same worker keep making progress.
			await d.write(4096, [bytes]);
			await d.flush();
			assert.equal(await w.closeAnswer(), 2);
		}
		const read = new Uint8Array(4096);
		await d.read(op === "freeze" ? 4096 : 0, [read]);
		assert.deepEqual(read, bytes);
		t.diagnostic(`${op} finished in ${ms} ms, hold at kernel entry ${entries[0]}`);
	});
}
