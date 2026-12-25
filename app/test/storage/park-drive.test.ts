// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ModelDir } from "../../../disk/test/model.ts";
import type { Vm } from "../../../mem/src/vm.ts";
import type { StorageNote } from "../../src/storage.ts";

const sdk = resolve(process.env.WORK ?? resolve(import.meta.dirname, "../../.work"), "sdk/js/core/fs.ts");
registerHooks({ resolve(id, context, next) {
	return id === "unkernel-sdk/core/fs.ts" ? { url: pathToFileURL(sdk).href, shortCircuit: true } : next(id, context);
} });
const { MachineStorage } = await import("../../src/storage-disk.ts");

test("a resumed worker tells the page when a saved mount is disconnected", async () => {
	const notes: StorageNote[] = [];
	const storage = new MachineStorage("resume", {
		limit: null, diskBytes: 0, base: null, copy: null,
		place: { path: "/home/user/PC", uid: 1000, gid: 1000 },
		folders: [{ id: "work", name: "Work", readOnly: false, dir: null }],
	}, (n) => notes.push(n));
	await storage.open(new ModelDir().home(), { machine: "resume", size: 1 << 20, segment: 192 << 10, create: true }, { waitMs: 0 });
	const device = storage.device(() => {});
	try {
		const mount = storage.options("", true, { folders: { work: { seen: {}, lost: [] } } }).mounts!["/home/user/PC/Work"]!;
		assert.equal(mount.fs.connected, false);
		storage.started({} as Vm, true);
		assert.deepEqual(notes.filter((n) => n.what === "folder"), [
			{ t: "storage", what: "folder", id: "work", state: "off" },
		]);
	} finally {
		device.close();
	}
});

test("a silent folder fails the snapshot before the kernel deadline and can finish later", async (t) => {
	const notes: StorageNote[] = [];
	const storage = new MachineStorage("park", {
		limit: null, diskBytes: 0, base: null, copy: null,
		place: { path: "/home/user/PC", uid: 1000, gid: 1000 },
		folders: [{ id: "work", name: "Work", readOnly: false, dir: null }],
	}, (n) => notes.push(n));
	const disk = await storage.open(new ModelDir().home(), { machine: "park", size: 1 << 20, segment: 192 << 10, create: true }, { waitMs: 0 });
	const fs = storage.options("", true).mounts!["/home/user/PC/Work"]!.fs;
	const entered = Promise.withResolvers<void>(), drive = Promise.withResolvers<void>();
	t.mock.method(fs, "sync", async () => { entered.resolve(); await drive.promise; });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let outcome = "pending";
	const save = storage.parked().then(() => { outcome = "saved"; }, () => { outcome = "failed"; });
	try {
		await entered.promise;
		t.mock.timers.tick(119_999);
		await nextTurn();
		assert.equal(outcome, "failed", "the snapshot must release the guest before its 120-second commit deadline");
		assert.ok(notes.some((n) => n.what === "folder" && n.id === "work" && (n.state === "lost" || n.state === "failed")));
		drive.resolve();
		await save;
		const again = await storage.parked();
		assert.deepEqual(again.folders.work, { seen: {}, lost: [] });
	} finally {
		drive.resolve();
		await save;
		disk.close();
	}
});
