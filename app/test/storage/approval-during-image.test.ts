// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { copiesIn } from "../../../disk/src/folder-copy.ts";
import { machine } from "./copy-fixture.ts";
import { replace } from "./copy-question.ts";

test("an index replaced during image verification needs fresh approval before publication", async () => {
	const a = await machine(), b = await machine();
	try {
		await a.write(1, 0, 1);
		await a.copy();
		const [first] = await copiesIn(a.dir);
		assert.ok(first);
		const before = new Map(a.folder.files);
		await a.write(2, 0, 1);
		await a.copy();
		const [later] = await copiesIn(a.dir);
		assert.ok(later && later.seq > first.seq);
		const next = a.folder.files.get("index-b.json");
		assert.ok(next);
		const added = [...a.folder.files].filter(([name]) => !name.startsWith("index-") && !before.has(name));
		a.folder.files = new Map(before);
		await a.storage.call("storage-copy", null);

		const image = [...before.values()].find((f) => f.name.startsWith("system-1-"));
		assert.ok(image);
		const slice = image.slice.bind(image);
		let returned = false;
		image.slice = (...args) => {
			if (!returned) {
				returned = true;
				for (const [name, part] of added) a.folder.files.set(name, part);
				a.folder.files.set("index-a.json", next);
			}
			return slice(...args);
		};
		await b.write(3, 0, 1);
		await replace(b, { id: "replacement", dir: a.parent, about: "B" }, first.disk.id);
		await b.storage.call("storage-copy-now", undefined).catch(() => {});
		assert.equal(returned, true, "the other generation arrived during verification");
		const indexes = await copiesIn(a.dir);
		assert.deepEqual(indexes.map((x) => [x.disk.id, x.seq]), [[later.disk.id, later.seq]]);
		assert.ok(b.notes.some((n) => n.what === "copy" && n.state === "failed" && n.disk === first.disk.id));
		assert.ok(!b.notes.some((n) => n.what === "copy" && n.state === "done"));
	} finally {
		a.device.close();
		b.device.close();
	}
});
