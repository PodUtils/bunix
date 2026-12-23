// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { copiesIn, type CopyIndex } from "../../../disk/src/folder-copy.ts";
import { machine } from "./copy-fixture.ts";
import { replace } from "./copy-question.ts";

async function slotFor(files: Map<string, File>, index: CopyIndex): Promise<[string, File]> {
	for (const name of ["index-a.json", "index-b.json"]) {
		const file = files.get(name);
		if (!file) continue;
		const text = await file.text(), x = JSON.parse(text.slice(text.indexOf("\n") + 1)) as CopyIndex;
		if (x.disk.id === index.disk.id && x.seq === index.seq) return [name, file];
	}
	throw new Error("the test generation has no index");
}

test("returning a different generation of the approved disk requires fresh approval", async () => {
	const a = await machine(), b = await machine();
	try {
		await a.write(1, 0, 1);
		await a.copy();
		const [first] = await copiesIn(a.dir);
		assert.ok(first);
		const original = new Map(a.folder.files);

		await a.write(2, 0, 1);
		await a.copy();
		const [later] = await copiesIn(a.dir);
		assert.ok(later && later.seq > first.seq && later.disk.id === first.disk.id);
		const backup = new Map(a.folder.files), [, laterFile] = await slotFor(backup, later);
		a.folder.files = new Map(original);
		await a.storage.call("storage-copy", null);

		await b.write(3, 0, 1);
		await replace(b, { id: "replacement", dir: a.parent, about: "B" }, first.disk.id);
		await b.copy();
		const [slot] = await slotFor(a.folder.files, first);
		for (const [name, file] of backup) {
			if (!name.startsWith("index-")) a.folder.files.set(name, file);
		}
		a.folder.files.set(slot, laterFile);
		const before = new Map(a.folder.files);
		await assert.rejects(b.storage.call("storage-copy-now", undefined), { name: "OtherCopyError" });
		assert.deepEqual(a.folder.files, before);
	} finally {
		a.device.close();
		b.device.close();
	}
});

test("a file with an incomplete copy header in a new folder survives the first publication", async () => {
	const m = await machine();
	try {
		const name = "index-a.json", content = "bunix copy \nNotes for the folder";
		m.folder.files.set(name, new File([content], name));
		await m.storage.call("storage-copy-now", undefined).catch(() => {});
		assert.equal(await m.folder.files.get(name)?.text(), content);
	} finally {
		m.device.close();
	}
});

test("an unrelated empty second slot survives beside a valid copy", async () => {
	const m = await machine();
	try {
		await m.write(1, 0, 1);
		await m.copy();
		const name = ["index-a.json", "index-b.json"].find((n) => !m.folder.files.has(n));
		assert.ok(name);
		const empty = new File([], name);
		m.folder.files.set(name, empty);
		await m.storage.call("storage-copy-now", undefined).catch(() => {});
		assert.equal(m.folder.files.get(name), empty);
	} finally {
		m.device.close();
	}
});
