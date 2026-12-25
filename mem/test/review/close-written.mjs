// SPDX-License-Identifier: 0BSD
// Stop after current RAM was captured but before the snapshot-file write.
// The first checkpoint survived a process kill without durable file names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Drive, noSpace } from "../saves-disk.ts";
import { FAILED, WRITTEN } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const power of [false, true]) test(`intermediate written status at ${power ? "power cut" : "process kill"}`, async t => {
	const drive = new Drive(() => 0), main = await savedDisk("main");
	drive.syncNames = async () => { throw noSpace; };
	const entered = Promise.withResolvers(), finish = Promise.withResolvers();
	const current = new Uint8Array(1048576);
	current[0] = 93;
	const w = await bootWorker(t, main, { drive, power: false, prepare: async (s, memory, meta) => {
		assert.equal((await s.save(memory, undefined, meta, { quick: true })).named, false);
	}, kernel: { async snapshot(o) {
		const seal = main.snapshotSeal();
		await seal.done;
		await o.commit({ memory: current, input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
		await o.hold();
	} } });
	w.vm.onParked = async () => { entered.resolve(); await finish.promise; throw noSpace; };
	const result = new Int32Array(new SharedArrayBuffer(4));
	w.send({ t: "save-now", done: result, page: { text: "", seen: 0 } });
	await entered.promise;
	const advertised = Atomics.load(result, 0);
	drive.restart(power, true);
	const reopened = await w.reopen();
	let found = null;
	try {
		if (reopened.present) {
			const bytes = new Uint8Array(current.length);
			await reopened.load(bytes, bytes.length);
			found = bytes[0];
		}
	} finally { reopened.close(); }
	finish.resolve();
	await Atomics.waitAsync(result, 0, advertised, 1500).value;
	assert.equal(Atomics.load(result, 0), FAILED);
	t.diagnostic(`intermediate ${advertised}; live byte 93; recovered ${found}; final ${FAILED}`);
	if (!power) assert.equal(found, 91);
	assert.notEqual(advertised, WRITTEN, "current RAM was still outside the save file");
});
