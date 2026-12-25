// SPDX-License-Identifier: 0BSD
// Send real base replacements through the same worker registration as the app.
// Compare the saved metadata with the disk while the close still stands.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { ModelDir } from "../../../disk/test/model.ts";
import { disksDiffer } from "../../../mem/src/guard.ts";
import { SAVED } from "../../../mem/src/protocol.ts";
import { bootWorker } from "../../../mem/test/review/hold-worker.mjs";
import { savedFile } from "../storage/base-file.ts";
import { readEnvelope } from "../../src/envelope.ts";

const { MachineStorage } = await import("../../src/storage-disk.ts");
const { machineHooks } = await import("../../src/disks.ts");

for (const late of [false, true]) test(`replace a base ${late ? "during capture" : "before close"}`, { timeout: 12000 }, async t => {
	let file = await savedFile(43);
	const { about } = await readEnvelope(file);
	const started = Promise.withResolvers(), release = Promise.withResolvers();
	const handle = {
		kind: "file", name: file.name, getFile: async () => file,
		isSameEntry: async other => other === handle,
		async createWritable() {
			const parts = [];
			return {
				async write(bytes) {
					started.resolve();
					await release.promise;
					parts.push(bytes.slice());
				},
				async close() { file = new File(parts, file.name); },
				async abort() {},
			};
		},
	};
	const home = new ModelDir().home();
	const open = async create => {
		const s = new MachineStorage("review", { limit: null, diskBytes: 0, base: handle, copy: null, place: null, folders: [] }, () => {});
		await s.open(home, { machine: "review", create, size: 0, segment: 192 << 10 }, { waitMs: 0 });
		return s;
	};
	await (await open(true)).device(() => {}).stop();
	const storage = await open(false), main = storage.device(() => {});
	const { looks, changes } = machineHooks();
	const w = await bootWorker(t, main, {
		root: { resolve: async f => f === handle ? [file.name] : null },
		hooks: { looks, changes, call: (_vm, op, arg) => storage.call(op, arg) },
		kernel: { async snapshot(o) {
			const seal = main.snapshotSeal();
			await seal.done;
			const ram = new Uint8Array(1048576);
			ram[0] = 93;
			await o.commit({ memory: ram, input: new Uint8Array(), disks: [seal.state] }, new AbortController().signal);
			return o.hold();
		} },
	});
	storage.started(w.vm, true);
	const captured = Promise.withResolvers(), resume = Promise.withResolvers();
	const parked = w.vm.onParked;
	w.vm.onParked = async () => {
		captured.resolve();
		if (late) await resume.promise;
		return parked();
	};
	const replace = () => w.ask("storage-save-over", { file: handle, about, whole: false });
	let order, closing, firstAnswer;
	if (late) {
		w.send({ t: "use" });
		closing = w.closeAnswer();
		await captured.promise;
		order = replace();
		await Promise.race([started.promise, pause(100)]);
		resume.resolve();
	} else {
		order = replace();
		await Promise.race([started.promise, order.then(r => { throw new Error(JSON.stringify(r)); })]);
		closing = w.closeAnswer();
	}
	try {
		firstAnswer = await Promise.race([closing, pause(200).then(() => null)]);
		release.resolve();
		const answer = firstAnswer ?? await closing;
		await Promise.race([order, pause(150)]);
		const now = main.snapshotState();
		const block = new Uint8Array(4096);
		await main.read(0, [block]);
		assert.ok(block.every(b => b === 43));
		w.send({ t: "go-on" });
		assert.equal((await order).error, undefined);
		w.vm.close();
		const snap = await w.reopen();
		try {
			t.diagnostic(`answer while staged ${firstAnswer}, final ${answer}`);
			if (!late) assert.equal(firstAnswer, null, "an existing replacement must finish first");
			if (answer === SAVED) assert.equal(disksDiffer(snap.meta().disks, [{ snapshotState: () => now }]), null,
				"a registered base replacement invalidated a confirmed close");
		} finally {
			snap.close();
		}
	} finally {
		release.resolve();
		resume.resolve();
	}
});
