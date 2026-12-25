// SPDX-License-Identifier: 0BSD
// Competing save and disk policies must preserve the selected point. Let
// each request reach the worker through its regular operation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { SAVED } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const first of ["close", "park", "renew"]) {
	test(`cache policy with ${first} first`, { timeout: 5000 }, async t => {
		const disk = await savedDisk("main"), captured = Promise.withResolvers(), finish = Promise.withResolvers();
		let dirty = true, snapshots = 0;
		const data = new Uint8Array(4096).fill(52), modes = [], ran = [];
		const w = await bootWorker(t, disk, { hooks: {
			looks: ["storage-use"],
			call: async (_vm, op) => { if (op === "storage-use") return snapshots; ran.push(op); },
		}, kernel: {
			async exec(_file, args) { ran.push(args.at(-1)); },
			async sync() { ran.push("sync"); await disk.flush(); return true; },
			async snapshot(o) {
				modes.push(o.dropCaches);
				if (o.dropCaches && dirty) {
					await disk.write(0, [data]);
					await disk.flush();
					dirty = false;
				}
				const s = disk.snapshotSeal();
				await s.done;
				const ram = new Uint8Array(1048576);
				if (dirty) ram.set(data, 4096);
				snapshots++;
				await o.commit({ memory: ram, input: new Uint8Array(), disks: [s.state] }, new AbortController().signal);
				await o.hold();
			},
		} });
		w.vm.onParked = async () => { captured.resolve(); await finish.promise; };
		const initial = first === "close" ? w.closeAnswer() : w.ask("freeze", { park: first === "park", noJobs: true });
		await captured.promise;
		const close = first === "close" ? initial : w.closeAnswer();
		if (first === "close") {
			const other = await w.ask("freeze", { park: true, noJobs: true });
			assert.equal(other.error?.code, "state");
		}
		finish.resolve();
		if (first !== "close") assert.equal((await initial).error, undefined);
		assert.equal(await close, SAVED);
		assert.deepEqual(modes, [first !== "close"]);
		assert.equal((await w.ask("storage-use")).value, 1);
		const stop = w.ask("exec", { file: "guest", args: ["stop"] });
		const sync = w.ask("sync");
		const exp = w.ask("save-to");
		await turn();
		assert.deepEqual(ran, []);
		w.send({ t: "go-on" });
		for (const result of await Promise.all([stop, sync, exp])) assert.equal(result.error, undefined);
		assert.deepEqual(ran, ["stop", "sync", "save-to"]);
		const block = new Uint8Array(4096);
		await disk.read(0, [block]);
		const point = disk.snapshotState();
		w.vm.close();
		const f = await w.reopen();
		try {
			const ram = new Uint8Array(1048576);
			await f.load(ram, ram.length);
			assert.deepEqual(f.meta().disks, [point]);
			if (first === "close") {
				assert.deepEqual(ram.slice(4096, 8192), data);
				assert.ok(block.every(b => b === 0));
			} else assert.deepEqual(block, data);
		} finally { f.close(); }
		t.diagnostic(`dropCaches=${modes[0]}, stop/sync/export entered once after go-on`);
	});
}
