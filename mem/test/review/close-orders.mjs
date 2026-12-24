// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { FAILED, OLDER, SAVED } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const older of [false, true]) test(`six orders across two closes and two cancellations, older ${older}`, async t => {
	const main = await savedDisk("main"), seen = [];
	const hooks = { looks: ["look"], call: async (_vm, op, id) => {
		if (op === "look") return seen.length;
		seen.push(id);
		if (id === 2) throw new Error("operation failed");
		return id;
	} };
	const w = await bootWorker(t, main, { hooks, kernel: { async snapshot(o) {
		if (older) throw new Error("snapshot: block requests in flight");
		const seal = main.snapshotSeal();
		await seal.done;
		await o.commit({ memory: new Uint8Array(1048576), input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
		await o.hold();
	} } });
	assert.equal(await w.closeAnswer(), older ? OLDER : SAVED);
	const replies = [0, 1, 2].map(id => w.ask("order", id));
	assert.equal((await w.ask("look")).value, 0);
	assert.equal(await w.closeAnswer(), older ? OLDER : SAVED);
	replies.push(w.ask("order", 3));
	await turn();
	assert.deepEqual(seen, []);
	w.send({ t: "go-on" });
	await turn();
	replies.push(w.ask("order", 4));
	w.send({ t: "go-on" });
	replies.push(w.ask("order", 5));
	const result = await Promise.all(replies);
	assert.deepEqual(seen, [0, 1, 2, 3, 4, 5]);
	assert.deepEqual(result.map(r => r.error ? "failed" : r.value), [0, 1, "failed", 3, 4, 5]);
});

test("cancel and immediately close again after sending input during capture", async t => {
	const main = await savedDisk("main"), input = [], captured = Promise.withResolvers(), finish = Promise.withResolvers();
	const w = await bootWorker(t, main, { kernel: {
		write(data) { input.push(...data); },
		async snapshot(o) {
			const seal = main.snapshotSeal();
			await seal.done;
			await o.commit({ memory: new Uint8Array(1048576), input: Uint8Array.from(input), disks: [seal.state] }, new AbortController().signal);
			await o.hold();
		},
	} });
	w.vm.onParked = async () => { captured.resolve(); await finish.promise; };
	const a = w.closeAnswer();
	await captured.promise;
	w.send({ t: "go-on" });
	await turn();
	// Machine.goOn flushes console input before a second saveNow call.
	w.send({ t: "write", data: Uint8Array.of(88) });
	await turn();
	const b = w.closeAnswer();
	finish.resolve();
	const [first, second] = await Promise.all([a, b]);
	assert.equal(first, FAILED);
	const frozen = w.vm.frozen;
	w.vm.close();
	const snap = await w.reopen();
	try {
		const retained = [...Buffer.from(snap.meta().host.input, "base64")];
		t.diagnostic(`answers ${first},${second}; frozen ${frozen}; kernel input ${input}; saved input [${retained}]`);
		if (second === SAVED) assert.deepEqual(retained, [88], "the second close certified a save missing the delivered key");
	} finally {
		snap.close();
	}
});
