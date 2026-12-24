// SPDX-License-Identifier: 0BSD
// The app permits save-over on an OPFS base. Pause its file writer while
// a returned guest answers the close request, then let the replacement end.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn, setTimeout as pause } from "node:timers/promises";
import { ModelDir } from "../../../disk/test/model.ts";
import { disksDiffer } from "../../../mem/src/guard.ts";
import { bootWorker } from "../../../mem/test/review/hold-worker.mjs";
import { savedFile } from "../storage/base-file.ts";
import { readEnvelope } from "../../src/envelope.ts";

const { MachineStorage } = await import("../../src/storage-disk.ts");

test("an in-progress save over an OPFS base cannot invalidate a confirmed close", { timeout: 12000 }, async t => {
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
	const first = (await open(true)).device(() => {});
	await first.stop();
	const storage = await open(false), main = storage.device(() => {});
	const w = await bootWorker(t, main, { root: { resolve: async f => f === handle ? [file.name] : null } });
	const replace = storage.call("storage-save-over", { file: handle, about, whole: false });
	await Promise.race([started.promise, replace.then(() => { throw new Error("no base write"); })]);
	const closing = w.closeAnswer();
	await turn();
	release.resolve();
	let mismatch = null;
	try {
		if (await closing === 1) {
			// A writer that respects the lock can stay pending until go-on.
			await Promise.race([replace, pause(250)]);
			mismatch = disksDiffer(w.states, w.disks);
		}
	} finally {
		w.send({ t: "go-on" });
		await replace;
	}
	const block = new Uint8Array(4096);
	await main.read(0, [block]);
	assert.ok(block.every(b => b === 43));
	assert.equal(mismatch, null, "the base replacement invalidated the saved answer");
});
