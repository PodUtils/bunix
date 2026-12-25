// SPDX-License-Identifier: 0BSD
// Pause at SnapFile's actual scheduling yield in the last MiB of a 4 MiB
// capture. Deliver normal worker messages while the prior save is writing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { Codec } from "../../src/codec.ts";
import { FAILED, SAVED } from "../../src/protocol.ts";
import { noSpace } from "../saves-disk.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const scenario of ["no input", "key", "quota and key"]) test(`go-on during the last save part: ${scenario}`, { timeout: 8000 }, async t => {
	const disk = await savedDisk("main"), ram = new Uint8Array(4 * 1048576).fill(77), keys = [];
	let saves = 0;
	const w = await bootWorker(t, disk, { memoryMiB: 4, kernel: {
		write(b) { keys.push(...b); },
		async snapshot(o) {
			const seal = disk.snapshotSeal();
			await seal.done;
			await o.commit({ memory: ram, input: Uint8Array.from(keys), disks: [seal.state] }, new AbortController().signal);
			saves++;
			await o.hold();
		},
	} });
	const reached = Promise.withResolvers(), resume = Promise.withResolvers();
	let seen = 0, stoppedAt = 0, clock = 0;
	const hash = Codec.prototype.hashPage, channel = globalThis.MessageChannel;
	t.mock.method(Codec.prototype, "hashPage", function(...args) { seen++; return hash.apply(this, args); });
	// Make the writer take each normal yield. Do not interrupt a sync write.
	const now = performance.now.bind(performance);
	t.mock.method(performance, "now", () => now() + (clock += 9));
	globalThis.MessageChannel = class extends channel {
		constructor() {
			super();
			if (seen < 768 || stoppedAt) return;
			stoppedAt = seen;
			const post = this.port2.postMessage.bind(this.port2);
			this.port2.postMessage = (...args) => { reached.resolve(); void resume.promise.then(() => post(...args)); };
		}
	};
	t.after(() => { globalThis.MessageChannel = channel; });
	const start = () => {
		const done = new Int32Array(new SharedArrayBuffer(4));
		w.send({ t: "save-now", done, page: { text: "", seen: 0 } });
		return done;
	};
	const first = start();
	await reached.promise;
	w.send({ t: "go-on" });
	await turn();
	if (scenario !== "no input") w.send({ t: "write", data: Uint8Array.of(70) });
	await turn();
	const next = start();
	let full = false;
	if (scenario === "quota and key") w.drive.before = e => {
		if (e.op === "write") { full = true; w.drive.before = undefined; throw noSpace; }
	};
	resume.resolve();
	const deadline = Date.now() + 4000;
	while ([0, 3].includes(next[0])) { assert.ok(Date.now() < deadline); await turn(); }
	assert.equal(first[0], FAILED);
	assert.equal(next[0], SAVED);
	assert.equal(full, scenario === "quota and key");
	w.vm.close();
	const snap = await w.reopen();
	try {
		const loaded = new Uint8Array(ram.length);
		await snap.load(loaded, loaded.length);
		assert.ok(Buffer.from(loaded).equals(ram));
		assert.deepEqual([...Buffer.from(snap.meta().host.input, "base64")], keys);
		assert.deepEqual(keys, scenario === "no input" ? [] : [70]);
		t.diagnostic(`paused at hash ${stoppedAt}/1024, answers ${first[0]},${next[0]}, ${saves} committed, keys ${keys.length}`);
	} finally { snap.close(); }
});
