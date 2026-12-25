// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { FAILED, OLDER } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const reclose of [false, true]) test(`cancel a close during renewal load, reclose ${reclose}`, async t => {
	const closing = new Int32Array(new SharedArrayBuffer(4)), a = new Int32Array(new SharedArrayBuffer(4)), b = new Int32Array(new SharedArrayBuffer(4));
	const main = await savedDisk("main"), data = new Uint8Array(4096).fill(61), old = main.snapshotState();
	let write, applications = 0;
	const apply = main.disk.write.bind(main.disk);
	main.disk.write = (...args) => { applications++; return apply(...args); };
	const close = (send, done) => send({ t: "save-now", done, page: { text: "", seen: 0 } });
	Atomics.store(closing, 0, 1);
	const w = await bootWorker(t, main, { message: { renews: true, closing }, duringLoad: async send => {
		assert.ok(main.hold.on);
		close(send, a);
		await turn();
		Atomics.store(closing, 0, 0);
		send({ t: "go-on" });
		if (reclose) {
			await turn();
			Atomics.store(closing, 0, 1);
			close(send, b);
		}
	}, hooks: { started() { write = Promise.resolve(main.write(0, [data])); } } });
	for (const cell of reclose ? [a, b] : [a]) {
		const end = performance.now() + 2000;
		while ([0, 3].includes(Atomics.load(cell, 0))) {
			assert.ok(performance.now() < end, "a close did not settle");
			await turn();
		}
	}
	assert.equal(a[0], FAILED);
	if (reclose) {
		assert.equal(b[0], OLDER);
		assert.deepEqual(main.snapshotState(), old);
		assert.equal(applications, 0);
		Atomics.store(closing, 0, 0);
		w.send({ t: "go-on" });
	}
	await write;
	assert.equal(main.hold.on, false);
	assert.equal(applications, 1);
	assert.notEqual(main.snapshotState().gen, old.gen);
	t.diagnostic(`A=${a[0]}, B=${b[0]}, applied ${applications} after cancellation`);
});

test("a new close after a cancelled renewal is seen before the first guest write", async t => {
	const closing = new Int32Array(new SharedArrayBuffer(4)), result = new Int32Array(new SharedArrayBuffer(4));
	const main = await savedDisk("main"), old = main.snapshotState();
	let write, heldAtLoad;
	// The old close ended before the worker sampled the flag.
	Atomics.store(closing, 0, 1);
	Atomics.store(closing, 0, 0);
	const w = await bootWorker(t, main, { message: { renews: true, closing }, duringLoad: async send => {
		heldAtLoad = main.hold.on;
		// A second close starts while the SDK is loading the saved RAM.
		Atomics.store(closing, 0, 1);
		send({ t: "save-now", done: result, page: { text: "", seen: 0 } });
		await turn();
	}, hooks: { started() { write = Promise.resolve(main.write(0, [new Uint8Array(4096).fill(8)])); } } });
	const deadline = performance.now() + 3000;
	while ([0, 3].includes(result[0])) {
		assert.ok(performance.now() < deadline);
		await turn();
	}
	const changed = main.snapshotState().gen !== old.gen;
	t.diagnostic(`held at load ${heldAtLoad}, flag ${closing[0]}, answer ${result[0]}, generation changed ${changed}`);
	Atomics.store(closing, 0, 0);
	w.send({ t: "go-on" });
	await write;
	assert.equal(changed, false, "a close that began during restore missed the hold");
});
