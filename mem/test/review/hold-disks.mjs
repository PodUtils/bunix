// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { disksDiffer } from "../../src/guard.ts";
import { Drive, flushError } from "../saves-disk.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

for (const mode of ["main only", "extra before close", "extra after close"]) {
	test(mode, { timeout: 10000 }, async t => {
		const main = await savedDisk("main"), extra = mode.startsWith("extra") ? await savedDisk("extra") : null;
		const w = await bootWorker(t, main, { more: extra ? [extra] : [] });
		const data = new Uint8Array(4096).fill(37);
		if (mode === "extra before close" && !extra.hold.on) await extra.write(0, [data]);
		const answer = await w.closeAnswer();
		if (mode === "main only") assert.equal(answer, 1);
		if (answer === 2) return;
		assert.equal(answer, 1);
		const written = Promise.resolve((extra ?? main).write(0, [data]));
		// A timer or input can ask to release the writes after the answer.
		w.vm.use();
		await turn();
		try {
			assert.equal(disksDiffer(w.states, w.disks), null, "a disk changed after the saved answer");
		} finally {
			w.send({ t: "go-on" });
			await turn();
			w.vm.use();
			await written;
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
		if (answer === 2) return;
		assert.equal(answer, 1);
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
