// SPDX-License-Identifier: 0BSD
// Fail the first physical operation released by go-on, before and after it
// reaches storage. Check guest completion, the next close and recovery.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SegDevice } from "../../../disk/src/device.ts";
import { SegDisk } from "../../../disk/src/disk.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { snapshotMatches } from "../../src/guard.ts";
import { FAILED, OLDER, SAVED } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

const { BlockHost } = await import(pathToFileURL(resolve(process.env.WORK ?? "app/.work", "sdk/js/core/block.ts")).href);
const direct = process.env.REVIEW_DIRECT === "1";
for (const phase of ["fallback", "parking"]) for (const op of ["write", "flush"]) for (const after of [false, true]) {
	test(`${phase}: fail ${after ? "after" : "before"} ${op} at go-on`, { timeout: 7000 }, async t => {
		const dir = new ModelDir(), first = await savedDisk("main", dir);
		await first.stop();
		const raw = dir.mount(), fault = new Error("release I/O error");
		let armed = false, hit = "";
		const storage = { ...raw, async open(name, create) {
			const f = await raw.open(name, create);
			return { ...f, [op]: (...args) => {
				const fire = armed && !hit;
				if (fire) hit = `${name} ${op}`;
				if (fire && !after) throw fault;
				const value = f[op](...args);
				if (fire) throw fault;
				return value;
			} };
		} };
		const opts = { name: "main", waitMs: 0, batch: 4 };
		const main = new SegDevice(await SegDisk.open(storage, opts));
		const ram = new Uint8Array(1048576), dv = new DataView(ram.buffer);
		const host = new BlockHost({ dv: () => dv, u8: () => ram, log() {}, irqAddr: 0, setIrqBits() {}, wake() {} }, [main]);
		const { wasm_driver_block_submit: submit, wasm_driver_block_reap: reap } = host.imports();
		const queued = Promise.withResolvers(), settled = Promise.withResolvers();
		const parkEntered = Promise.withResolvers(), allowIssue = Promise.withResolvers();
		let submissions = 0, status;
		const issue = () => {
			dv.setUint32(68, 1, true);
			dv.setBigUint64(80, 4096n, true);
			dv.setUint32(88, 1, true);
			dv.setInt32(92, -1234, true);
			dv.setBigUint64(96, 4096n, true);
			dv.setBigUint64(104, 4096n, true);
			ram.fill(57, 4096, 8192);
			submissions++;
			status = submit(64n);
			assert.equal(status, direct ? -5 : 1);
			queued.resolve();
		};
		let slowPark = phase === "parking";
		const w = await bootWorker(t, main, { message: { renews: direct, closing: new Int32Array(new SharedArrayBuffer(4)) }, kernel: { async snapshot(o) {
			if (slowPark) {
				slowPark = false;
				parkEntered.resolve();
				if (direct) await allowIssue.promise;
				issue();
				await settled.promise;
				throw fault;
			}
			const seal = main.snapshotSeal();
			await seal.done;
			await o.commit({ memory: ram, input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
			await o.hold();
		} } });
		assert.equal(main.hold.on, !direct);
		let closing;
		if (direct) {
			// With no held request the first close can save. Issue the same guest
			// write at the point at which go-on dispatched it in the held case.
			closing = w.closeAnswer();
			if (phase === "fallback") assert.equal(await closing, SAVED);
			else await parkEntered.promise;
			w.send({ t: "go-on" });
			await turn();
			armed = true;
			if (phase === "fallback") issue();
			else allowIssue.resolve();
			await queued.promise;
		} else {
			if (phase === "fallback") issue();
			closing = w.closeAnswer();
			await queued.promise;
			if (phase === "fallback") assert.equal(await closing, OLDER);
			assert.equal(reap(), 0n);
			armed = true;
			w.send({ t: "go-on" });
		}
		await turn();
		try {
			assert.ok(hit, "go-on must let the write proceed before waiting for the save");
			assert.equal(submissions, 1);
			if (direct) assert.deepEqual([status, reap()], [-5, 0n]);
			else assert.deepEqual([dv.getInt32(92, true), reap(), reap()], [-5, 64n, 0n]);
			assert.equal(main.disk.failed, fault);
		} finally { settled.resolve(); }
		if (phase === "parking") assert.equal(await closing, FAILED);
		await turn();
		// A failure can make the published generation uncertain. A true answer
		// must still fit the actual disk after power loss.
		const next = await w.closeAnswer();
		w.drive.restart(true, true);
		dir.powerCut(() => 0.999);
		const again = new SegDevice(await SegDisk.open(dir.mount(), opts));
		const snap = await w.reopen();
		try {
			const match = snapshotMatches(snap, { kernelId: "test", abi: "test", cpus: 1, memoryBytes: ram.length, disks: [again] });
			t.diagnostic(`${direct ? "unheld" : "held"} ${hit}, guest -EIO once, next close ${next}, recovery ${match.ok ? "matched" : match.code}`);
			if (next === SAVED) {
				assert.ok(match.ok, "the confirmed save does not fit the drive after the release error");
				const recovered = new Uint8Array(ram.length);
				await snap.load(recovered, recovered.length);
				assert.ok(Buffer.from(recovered).equals(ram));
			}
		} finally { again.close(); snap.close(); }
	});
}
