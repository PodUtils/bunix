// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { copiesIn } from "../../../disk/src/folder-copy.ts";
import { machine } from "./copy-fixture.ts";

test("a PC file that replaces a retired checkpoint survives cleanup", async () => {
	const m = await machine();
	try {
		await m.write(1, 0, 1);
		await m.copy();
		await m.write(2, 1, 1);
		await m.copy();
		const [recent, fallback] = await copiesIn(m.dir);
		assert.ok(recent && fallback);
		const name = recent.ckpt.file, original = m.folder.files.get(name)!;
		const replacement = new Uint8Array(original.size).fill(83);
		m.folder.files.set(name, new File([replacement], name, { lastModified: original.lastModified }));
		await m.write(3, 2, 1);
		await m.copy();
		assert.ok(!(await copiesIn(m.dir)).some((x) => x.ckpt.file === name), "the old checkpoint is retired");
		const kept = m.folder.files.get(name);
		assert.ok(kept, "cleanup deleted the PC file at the old checkpoint name");
		assert.deepEqual(new Uint8Array(await kept.arrayBuffer()), replacement);
	} finally {
		m.device.close();
	}
});
