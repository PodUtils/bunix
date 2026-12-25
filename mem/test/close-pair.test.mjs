// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { SegDevice } from "../../disk/src/device.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { ModelDir } from "../../disk/test/model.ts";
import { snapshotMatches } from "../src/guard.ts";
import { OLDER } from "../src/protocol.ts";
import { bootWorker, savedDisk } from "./review/hold-worker.mjs";

for (const ms of [400, 2500]) {
	test(`an immediate close keeps the previous pair after a ${ms} ms return`, async t => {
		const files = new ModelDir(), disk = await savedDisk("main", files);
		const kernel = {
			async exec() { return { exitCode: 0, stdout: "1 S init\n" }; },
			async snapshot() {
				const sealed = disk.snapshotSeal();
				await sealed.done;
				throw new Error("no space for replacement RAM");
			},
		};
		const w = await bootWorker(t, disk, { kernel });
		w.vm.report.ms = ms;
		const bytes = new Uint8Array(4096).fill(18);
		let completed = false;
		void Promise.resolve(disk.write(0, [bytes])).then(() => { completed = true; });
		assert.ok(disk.hold.waits);
		const answer = await w.closeAnswer({ asks: true });
		w.drive.restart(true, true);
		files.powerCut(() => 0.999);
		const live = new SegDevice(await SegDisk.open(files.mount(), { name: "main", waitMs: 0 }));
		const snap = await w.reopen();
		try {
			const match = snapshotMatches(snap, { kernelId: "test", abi: "test", cpus: 1,
				memoryBytes: w.memory.length, disks: [live] });
			assert.ok(match.ok, JSON.stringify(match));
			const ram = new Uint8Array(w.memory.length);
			await snap.load(ram, ram.length);
			assert.deepEqual(ram, w.memory);
			const data = new Uint8Array(bytes.length);
			await live.read(0, [data]);
			assert.deepEqual(data, new Uint8Array(bytes.length));
			assert.equal(completed, false);
			assert.equal(answer, OLDER);
		} finally {
			await snap.close();
			live.close();
		}
	});
}
