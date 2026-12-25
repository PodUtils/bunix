// SPDX-License-Identifier: 0BSD
// Vm.start has armed the disk. The page reports use before the worker has
// assigned the returned Vm. The first write must still go through.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const early of [false, true]) {
	test(`use ${early ? "during restore" : "after the boot reply"} releases the new worker`, async t => {
		const disk = await savedDisk("main");
		const bytes = new Uint8Array(4096).fill(62);
		let pending;
		const w = await bootWorker(t, disk, { async duringLoad(send) {
			assert.equal(disk.hold.on, true);
			pending = disk.write(0, [bytes]);
			await turn();
			if (early) send({ t: "use" });
		} });
		try {
			if (!early) w.send({ t: "use" });
			await turn();
			assert.equal(disk.hold.on, false, "the worker forgot use reported during startup");
		} finally {
			w.vm.use();
			await pending;
		}
		const actual = new Uint8Array(bytes.length);
		await disk.read(0, [actual]);
		assert.deepEqual(actual, bytes);
	});
}
