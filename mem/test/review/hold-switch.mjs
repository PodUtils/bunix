// SPDX-License-Identifier: 0BSD
// The switch RETURN_WAITS of serve-vm.ts is off: a program that goes on after a return gets the answer to its first flush at once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

const block = new Uint8Array(4096).fill(37);
/** Whether a write and a flush have their answer some turns later. No timer: the longest wait of the first writes would end by itself. */
async function answered(main) {
	let done = false;
	const all = Promise.all([main.write(0, [block]), main.flush()]).then(() => (done = true));
	for (let i = 0; i < 50 && !done; i++) await turn();
	return { done, all };
}

test("the first write and flush after a return do not wait for a user", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), w = await bootWorker(t, main, { waits: false });
	assert.equal(main.hold.on, false);
	assert.equal((await answered(main)).done, true);
	assert.notEqual(main.snapshotState().gen, w.states[0].gen, "they are on the disk");
});

test("a new worker of a page that ends in this moment waits: nobody is there who feels it, and the save stays good", { timeout: 10_000 }, async (t) => {
	for (const ends of [1, 0]) await t.test(ends ? "it ends" : "it goes on", async (t) => {
		const closing = new Int32Array(new SharedArrayBuffer(4));
		closing[0] = ends;
		const main = await savedDisk("main"), w = await bootWorker(t, main, { waits: false, message: { renews: true, closing } });
		const { done, all } = await answered(main);
		assert.equal(done, !ends);
		assert.equal(main.snapshotState().gen === w.states[0].gen, !!ends);
		w.vm.use();
		await all;
	});
});
