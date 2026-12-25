// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { stageCopy } from "../../../disk/src/folder-copy.ts";
import { openDisk, switchDisk } from "../../../disk/src/home.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { machine } from "./copy-fixture.ts";

test("a forward clock change cannot retire the recovery copy", async (t) => {
	const m = await machine();
	try {
		await m.write(1, 0, 1);
		await m.copy();
		const durable = new Map(m.folder.files), expected = m.expected.slice();

		await m.write(2, 0, 1);
		await m.copy();
		const later = Date.now() + 3_600_000;
		t.mock.method(Date, "now", () => later);
		await m.write(3, 0, 1);
		await m.copy();

		// The drive kept deletions. It lost every new or replaced file.
		for (const [name, file] of m.folder.files) {
			if (durable.get(name) !== file) m.folder.files.delete(name);
		}
		const home = new ModelDir().home(), ref = { machine: "after-pull" };
		const staged = await stageCopy(home, ref, m.dir);
		await switchDisk(home, ref, staged.dir);
		const { disk } = await openDisk(home, { ...ref, size: 0 });
		try {
			const bytes = new Uint8Array(disk.size);
			await disk.read(0, [bytes]);
			assert.deepEqual(bytes, expected);
		} finally {
			disk.close();
		}
	} finally {
		m.device.close();
	}
});
