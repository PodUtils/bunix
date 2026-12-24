// SPDX-License-Identifier: 0BSD
// Observe the intermediate close status before snapshot commit has started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Drive, noSpace } from "../saves-disk.ts";
import { FAILED, WRITTEN } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

test("written is not advertised before a current save exists", async t => {
	const drive = new Drive(() => 0), main = await savedDisk("main");
	drive.syncNames = async () => { throw noSpace; };
	const entered = Promise.withResolvers(), finish = Promise.withResolvers();
	const w = await bootWorker(t, main, { drive, power: false, prepare: async (s, memory, meta) => {
		assert.equal((await s.save(memory, undefined, meta, { quick: true })).named, false);
	}, kernel: { async snapshot() {
		entered.resolve();
		await finish.promise;
		throw noSpace;
	} } });
	const result = new Int32Array(new SharedArrayBuffer(4));
	w.send({ t: "save-now", done: result, page: { text: "", seen: 0 } });
	await entered.promise;
	const advertised = Atomics.load(result, 0);
	drive.restart(true, true);
	const reopened = await w.reopen();
	try { assert.equal(reopened.present, false, "the old name existed only in the host cache"); }
	finally { reopened.close(); }
	finish.resolve();
	await Atomics.waitAsync(result, 0, advertised, 1500).value;
	assert.equal(Atomics.load(result, 0), FAILED);
	t.diagnostic(`status before any snapshot commit ${advertised}, snapshots after cut 0, final status ${FAILED}`);
	assert.notEqual(advertised, WRITTEN, "the worker advertised a current written save before capture");
});
