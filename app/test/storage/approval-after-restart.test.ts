// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { ModelDir } from "../../../disk/test/model.ts";
import { copiesIn } from "../../../disk/src/folder-copy.ts";
import { machine } from "./copy-fixture.ts";
import { question } from "./copy-question.ts";

for (const changed of [true, false]) test(`replacement answer after worker restart, destination ${changed ? "changed" : "unchanged"}`, async () => {
	const home = new ModelDir().home(), source = await machine();
	let worker = await machine(null, home);
	try {
		await source.write(1, 0, 1);
		await source.copy();
		const [original] = await copiesIn(source.dir);
		assert.ok(original);
		const choice = { id: "same-choice", dir: source.parent, about: {} };
		const approval = await question(worker, choice, original.disk.id);
		worker.device.close();
		worker = await machine(null, home);

		if (changed) {
			await source.write(2, 0, 1);
			await source.copy();
		}
		const before = new Map(source.folder.files);
		await worker.storage.call("storage-copy", { ...choice, approval });
		const update = worker.storage.call("storage-copy-now", undefined);
		if (changed) {
			await assert.rejects(update, { name: "OtherCopyError" });
			assert.ok(!worker.notes.some((n) => n.what === "copy" && n.state === "done"));
			assert.ok(worker.notes.some((n) => n.what === "copy" && n.state === "failed" && n.disk === approval.disk && n.approval));
			assert.equal(source.folder.files.size, before.size);
			for (const [name, file] of before) assert.equal(source.folder.files.get(name), file, name);
		} else {
			await update;
			assert.equal((await copiesIn(source.dir))[0]?.disk.id, approval.source);
			assert.ok(worker.notes.some((n) => n.what === "copy" && n.state === "done"));
		}
	} finally {
		source.device.close();
		worker.device.close();
	}
});
