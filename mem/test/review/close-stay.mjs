// SPDX-License-Identifier: 0BSD
// Keep the page alive after saveNow, without calling goOn from the test.
// Use Machine's real timer and serveVm's real deferred-call handling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn, setTimeout as pause } from "node:timers/promises";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

const { Machine } = await import("../../src/machine.ts");

test("a staying page automatically releases queued orders once", { timeout: 10000 }, async t => {
	const main = await savedDisk("main"), ran = [];
	const w = await bootWorker(t, main, { kernel: {
		async exec(file) { ran.push(file); return file; },
		async snapshot(o) {
			const seal = main.snapshotSeal();
			await seal.done;
			await o.commit({ memory: new Uint8Array(1048576), input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
			await o.hold();
		},
	} });
	const old = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
	Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
	t.after(() => { if (old) Object.defineProperty(globalThis, "crossOriginIsolated", old); else delete globalThis.crossOriginIsolated; });
	const original = globalThis.postMessage;
	let done, goes = 0;
	const port = {
		postMessage(m) {
			if (m.t === "boot") {
				queueMicrotask(() => {
					port.onmessage({ data: { t: "boot", ok: true, report: w.vm.report } });
					port.onmessage({ data: { t: "user" } });
				});
				return;
			}
			if (m.t === "save-now") done = m.done;
			if (m.t === "go-on") goes++;
			queueMicrotask(() => w.send(m));
		},
		terminate() {},
	};
	globalThis.postMessage = msg => { original(msg); queueMicrotask(() => port.onmessage?.({ data: msg })); };
	const m = await Machine.open({ module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
		codec: new ArrayBuffer(0), dir: "test", kernelId: "test", abi: "test", boot: { memoryMiB: 1 }, agent: { file: "guest", args: [] },
		policy: false, everyMs: 60000, view: { hidden: false, onChange: () => () => {} }, makeWorker: () => port });
	try {
		const begin = performance.now();
		m.saveNow(0);
		const deadline = begin + 1500;
		while (done[0] !== 1) {
			assert.ok(performance.now() < deadline, "the initial close did not confirm");
			await turn();
		}
		assert.equal(m.saveNow(0), true);
		const orders = [m.exec({ file: "one" }), m.exec({ file: "two" })];
		await turn();
		assert.deepEqual(ran, []);
		const result = await Promise.race([Promise.all(orders), pause(6500, "timeout", { ref: false })]);
		assert.deepEqual(result, ["one", "two"]);
		m.goOn();
		m.goOn();
		assert.deepEqual([goes, m.ending, ran], [1, false, ["one", "two"]]);
		t.diagnostic(`automatic go-on after ${Math.round(performance.now() - begin)} ms, two replies`);
	} finally { m.close(); }
});
