// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { CorruptDiskError } from "../../../disk/src/backend.ts";
import { LayerDisk } from "../../../disk/src/layer.ts";
import { savedFile } from "./base-file.ts";
import { machine } from "./copy-fixture.ts";

test("a native base stays read-only when the worker receives a save-over request", async () => {
	const file = await savedFile(1);
	let opens = 0;
	const handle = {
		getFile: async () => file,
		isSameEntry: async (other: unknown) => other === handle,
		createWritable: async () => { opens++; throw new Error("opened the base for writing"); },
	} as unknown as FileSystemFileHandle;
	const m = await machine(handle);
	try {
		await assert.rejects(m.storage.call("storage-save-over", { file: handle, whole: false, about: {} }));
		assert.equal(opens, 0, "the destination must be protected before the stream opens");
		const out = new Uint8Array(4096);
		await m.device.read(0, [out]);
		assert.ok(out.every((n) => n === 1), "the running machine can still read its file");
	} finally {
		m.device.close();
	}
});

test("continuing after damage reports degraded reads until a good file is attached", async (t) => {
	const file = await savedFile(1), handle = { getFile: async () => file } as FileSystemFileHandle;
	const m = await machine(handle), layer = m.device.disk;
	try {
		assert.ok(layer instanceof LayerDisk);
		const state = () => m.notes.filter((n) => n.what === "base").at(-1)?.state;
		const damage = () => t.mock.method(layer.base, "load", async () => { throw new CorruptDiskError("unreadable block"); });
		const out = new Uint8Array(4096);
		damage();
		const first = Promise.resolve(m.device.read(0, [out]));
		await nextTurn();
		assert.equal(state(), "damaged");
		await m.storage.call("storage-base-without", undefined);
		await assert.rejects(first, { name: "CorruptDiskError" });
		assert.equal(state(), "degraded");
		await m.storage.call("storage-base", handle);
		assert.equal(state(), "ok");
		await m.device.read(0, [out]);
		assert.ok(out.every((n) => n === 1));

		damage();
		const second = Promise.resolve(m.device.read(0, [out]));
		await nextTurn();
		assert.equal(state(), "damaged", "a new fault asks for another decision");
		await m.storage.call("storage-base", handle);
		await second;
		assert.equal(state(), "ok");
	} finally {
		m.device.close();
	}
});
