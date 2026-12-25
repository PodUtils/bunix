// SPDX-License-Identifier: 0BSD
// Cut both drives on the transition from the old checkpoint to a new save.
// A cold boot can be necessary, but no load may pair old RAM with new data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { snapshotMatches } from "../../src/guard.ts";
import { DATA } from "../../src/snaphead.ts";
import { Drive, interrupted, snapshotName } from "../saves-disk.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const point of ["held", "frame write", "payload flushed", "slot written", "slot flushed"]) {
	test(`memory and disk cut at ${point}`, async t => {
		const files = new ModelDir(), disk = await savedDisk("main", files);
		const drive = new Drive(() => 0), memory = new Uint8Array(1048576);
		memory[0] = 108;
		let pending, hit = false;
		const w = await bootWorker(t, disk, { drive, kernel: {
			async snapshot(o) {
				await pending;
				const seal = disk.snapshotSeal();
				await seal.done;
				await o.commit({ memory, input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
				return o.hold();
			},
		} });
		const change = new Uint8Array(4096).fill(57);
		pending = Promise.resolve(disk.write(0, [change]));
		// A dead worker cannot report completion of its remaining request.
		pending.catch(() => {});
		const cut = () => {
			hit = true;
			drive.before = drive.after = undefined;
			drive.restart(true, true);
			files.powerCut(() => 0.999);
		};
		if (point === "held") cut();
		else {
			drive.after = e => {
				if (!snapshotName(e.name)) return;
				const slot = e.at < DATA;
				const stage = e.op === "write" ? (slot ? "slot written" : "frame write")
					: e.op === "flush" ? (slot ? "slot flushed" : "payload flushed") : "";
				if (stage !== point) return;
				cut();
				throw interrupted;
			};
			const reply = await w.ask("freeze");
			assert.ok(reply.error);
		}
		assert.ok(hit);
		const fresh = new SegDevice(await SegDisk.open(files.mount(), { name: "main", waitMs: 0, batch: 4 }));
		const snap = await w.reopen();
		try {
			const bytes = new Uint8Array(change.length);
			await fresh.read(0, [bytes]);
			const old = !bytes.some(Boolean);
			assert.ok(old || Buffer.from(bytes).equals(change));
			const match = snapshotMatches(snap, { kernelId: "test", abi: "test", cpus: 1, memoryBytes: memory.length, disks: [fresh] });
			if (point === "held" || point === "slot flushed") {
				assert.ok(match.ok, JSON.stringify(match));
				assert.equal(old, point === "held");
			}
			if (match.ok) {
				const loaded = new Uint8Array(memory.length);
				await snap.load(loaded, loaded.length);
				assert.ok(Buffer.from(loaded).equals(old ? w.memory : memory), "RAM belongs to the recovered disk");
				t.diagnostic(`resumed the ${old ? "old" : "new"} pair`);
			} else {
				assert.equal(match.code, "snapshot-old");
				t.diagnostic(`cold boot: ${match.code}`);
			}
		} finally {
			snap.close();
			fresh.close();
			w.vm.use();
			await pending.catch(() => {});
		}
	});
}
