// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { copiesIn, stageCopy } from "../../../disk/src/folder-copy.ts";
import { openDisk, switchDisk } from "../../../disk/src/home.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { machine } from "./copy-fixture.ts";
import { replace } from "./copy-question.ts";

test("after a replacement, damage to the newest checkpoint restores the previous copy of the replacement disk", async () => {
	const a = await machine(), b = await machine();
	try {
		await a.write(1, 0, 1);
		await a.copy();
		const [original] = await copiesIn(a.dir);
		assert.ok(original);
		await a.storage.call("storage-copy", null);

		await b.write(3, 0, 1);
		const three = b.expected.slice();
		await replace(b, { id: "replacement", dir: a.parent, about: "replacement" }, original.disk.id);
		await b.copy();
		const [previous] = await copiesIn(a.dir);
		assert.ok(previous);
		assert.notEqual(previous.disk.id, original.disk.id);
		assert.equal(previous.about, "replacement");

		await b.write(4, 0, 1);
		await b.copy();
		const [latest] = await copiesIn(a.dir);
		assert.ok(latest && latest.seq > previous.seq);
		assert.equal(latest.disk.id, previous.disk.id);
		const checkpoint = a.folder.files.get(latest.ckpt.file)!;
		a.folder.files.set(latest.ckpt.file, new File([new Uint8Array(checkpoint.size)], checkpoint.name));

		const home = new ModelDir().home(), ref = { machine: "restored" };
		const staged = await stageCopy(home, ref, a.dir);
		assert.equal(staged.older, true);
		assert.equal(staged.index.disk.id, previous.disk.id, "restore selected a different Linux");
		assert.equal(staged.index.seq, previous.seq);
		await switchDisk(home, ref, staged.dir);
		const { disk } = await openDisk(home, { ...ref, size: 0 });
		try {
			const data = new Uint8Array(disk.size);
			await disk.read(0, [data]);
			assert.deepEqual(data, three);
		} finally {
			disk.close();
		}
	} finally {
		a.device.close();
		b.device.close();
	}
});
