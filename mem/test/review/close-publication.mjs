// SPDX-License-Identifier: 0BSD
// Exercise save-now itself while the resume hold remains armed. Cut both
// drives at each snapshot-file mutation and check the complete recovered pair.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { snapshotMatches } from "../../src/guard.ts";
import { FAILED, OLDER, SAVED } from "../../src/protocol.ts";
import { Drive, interrupted, noSpace, snapshotName, writeError } from "../saves-disk.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

async function trial(t, mode, at, after) {
	const files = new ModelDir(), main = await savedDisk("main", files), drive = new Drive(() => 0);
	const current = new Uint8Array(1048576);
	current[0] = 95;
	current[8192] = 72;
	const w = await bootWorker(t, main, { drive, kernel: { async snapshot(o) {
		assert.ok(main.hold.on, "freeze released the disk before capture");
		const seal = main.snapshotSeal();
		await seal.done;
		await o.commit({ memory: current, input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
		await o.hold();
	} } });
	const crash = power => {
		drive.restart(power, true);
		if (power) files.powerCut(() => 0.999);
		else files.kill();
	};
	let calls = 0, fired = false;
	const trigger = e => {
		if (!snapshotName(e.name) || ++calls !== at) return;
		fired = true;
		drive.before = drive.after = undefined;
		if (mode === "kill" || mode === "power") {
			crash(mode === "power");
			throw interrupted;
		}
		throw mode === "full" ? noSpace : writeError;
	};
	if (after) drive.after = trigger;
	else drive.before = trigger;
	const answer = await w.closeAnswer();
	drive.before = drive.after = undefined;
	if (mode === "reference") assert.equal(answer, SAVED);
	else assert.ok(fired, `missing file operation ${at}`);
	const dead = mode === "kill" || mode === "power";
	if (!dead) {
		assert.ok([SAVED, OLDER, FAILED].includes(answer));
		crash(true);
	}
	const disk = new SegDevice(await SegDisk.open(files.mount(), { name: "main", waitMs: 0, batch: 4 }));
	const snap = await w.reopen();
	try {
		const match = snapshotMatches(snap, { kernelId: "test", abi: "test", cpus: 1, memoryBytes: current.length, disks: [disk] });
		assert.ok(match.ok, JSON.stringify(match));
		assert.deepEqual(disk.snapshotState(), w.states[0]);
		const bytes = new Uint8Array(current.length);
		await snap.load(bytes, bytes.length);
		const old = Buffer.from(bytes).equals(w.memory), fresh = Buffer.from(bytes).equals(current);
		assert.ok(old || fresh, "partial RAM image");
		if (!dead && answer === SAVED) assert.ok(fresh, "success rolled RAM back");
		return { calls, old, fresh };
	} finally {
		snap.close();
		disk.close();
	}
}

test("a close with a proven starting checkpoint keeps a matching pair at every file mutation", async t => {
	let count = 0, old = 0, fresh = 0;
	await t.test("uninterrupted", async s => { count = (await trial(s, "reference", Infinity, false)).calls; });
	assert.ok(count > 2);
	for (const mode of ["kill", "power", "full", "error"]) {
		for (let at = 1; at <= count; at++) for (const after of [false, true]) {
			await t.test(`${mode} ${after ? "after" : "before"} operation ${at}`, async s => {
				const r = await trial(s, mode, at, after);
				if (r.old) old++;
				else fresh++;
			});
		}
	}
	t.diagnostic(`${count} file operations, ${old} old and ${fresh} new complete pairs`);
});
