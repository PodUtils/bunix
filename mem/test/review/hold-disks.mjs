// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { disksDiffer } from "../../src/guard.ts";
import { Drive, flushError } from "../saves-disk.ts";
import { FAILED, OLDER } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const mode of ["main only", "extra before close", "extra after close"]) {
	test(mode, { timeout: 10000 }, async t => {
		const extraFiles = new ModelDir();
		const main = await savedDisk("main"), extra = mode.startsWith("extra") ? await savedDisk("extra", extraFiles) : null;
		const w = await bootWorker(t, main, { more: extra ? [extra] : [] });
		const data = new Uint8Array(4096).fill(37);
		let early, durable, flushed = false;
		if (mode === "extra before close") {
			early = extra.write(0, [data]);
			if (!extra.hold.on) await early;
		}
		try {
			const answer = await w.closeAnswer();
			// This kernel cannot make a new save, so the one that the guest came from is all there is.
			if (mode === "main only") assert.equal(answer, OLDER);
			else assert.equal(answer, FAILED, "a second writable disk rules out the older checkpoint");
			t.diagnostic(`close result ${answer}`);
			if (answer === FAILED) return;
			assert.equal(answer, OLDER);
			const device = extra ?? main;
			durable = Promise.resolve(device.write(0, [data])).then(() => device.flush()).then(() => { flushed = true; });
			// A timer or input can ask to release the writes after the answer.
			w.vm.use();
			await turn();
			let mismatch = disksDiffer(w.states, w.disks);
			if (extra && flushed) {
				extraFiles.powerCut(() => 0.999);
				const again = new SegDevice(await SegDisk.open(extraFiles.mount(), { name: "extra", batch: 4, waitMs: 0 }));
				try {
					const read = new Uint8Array(data.length);
					await again.read(0, [read]);
					assert.deepEqual(read, data, "the secondary write reached the medium");
					mismatch = disksDiffer(w.states, [main, again]);
					t.diagnostic("secondary flush acknowledged and its bytes recovered before go-on");
				} finally {
					again.close();
				}
			}
			assert.equal(mismatch, null, "a disk changed after the saved answer");
		} finally {
			w.send({ t: "go-on" });
			await turn();
			w.vm.use();
			await Promise.all([early, durable]);
		}
	});
}

for (const mode of ["unflushed names", "unflushed head"]) {
	test(mode, { timeout: 10000 }, async t => {
		const main = await savedDisk("main"), unnamed = mode === "unflushed names";
		const drive = new Drive(() => 0);
		if (unnamed) drive.syncNames = async () => { throw new DOMException("drive full", "QuotaExceededError"); };
		const w = await bootWorker(t, main, {
			drive, power: false,
			async prepare(snap, memory, meta) {
				const saved = await snap.save(memory, undefined, meta, { quick: unnamed });
				if (unnamed) {
					assert.equal(saved.named, false);
					return;
				}
				await snap.prove(snap.current);
				memory[0] = 92;
				// A process kill retains the newer slot after this flush fails.
				drive.before = e => {
					if (e.op === "flush" && [0, 4096].includes(e.at)) throw flushError;
				};
				await assert.rejects(snap.save(memory, undefined, meta, { quick: true }), e => e === flushError);
				drive.before = undefined;
			},
		});
		const answer = await w.closeAnswer();
		t.diagnostic(`close result ${answer} before power cut`);
		if (answer === FAILED) return;
		assert.equal(answer, OLDER);
		drive.restart(true, true);
		const recovered = await w.reopen();
		try {
			assert.ok(recovered.present, "a power cut removed the save after the saved answer");
			const bytes = new Uint8Array(w.memory.length);
			await recovered.load(bytes, bytes.length);
			assert.equal(bytes[0], w.memory[0], "a power cut restored older RAM after the saved answer");
			assert.ok(Buffer.from(bytes).equals(w.memory));
		} finally {
			recovered.close();
		}
	});
}
