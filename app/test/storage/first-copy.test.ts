// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { copiesIn, stageCopy } from "../../../disk/src/folder-copy.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { machine } from "./copy-fixture.ts";

test("an interrupted first publication leaves no advertised restore point", async () => {
	const m = await machine();
	let stopped = false;
	try {
		await m.write(1, 0, 1);
		m.folder.beforeClose = async (name) => {
			if (!name.startsWith("index-")) return;
			stopped = true;
			throw new DOMException("drive removed", "NotReadableError");
		};
		await assert.rejects(m.storage.call("storage-copy-now", undefined), { name: "NotReadableError" });
		assert.ok(stopped, "the failure occurred at publication");
		assert.deepEqual(await copiesIn(m.dir), []);
		assert.ok(!m.notes.some((n) => n.what === "copy" && n.state === "done"));
		await assert.rejects(stageCopy(new ModelDir().home(), { machine: "fresh" }, m.dir), { name: "CorruptDiskError" });
	} finally {
		m.device.close();
	}
});
