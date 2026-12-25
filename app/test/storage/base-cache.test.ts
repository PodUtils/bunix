// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { ModelDir } from "../../../disk/test/model.ts";
import { openFileLayer } from "../../src/in-place.ts";
import { savedFile } from "./base-file.ts";

test("a torn cache is rebuilt and cannot authorize a different base", async () => {
	const home = new ModelDir().home(), a = await savedFile(1), b = await savedFile(2);
	let selected = a;
	const handle = { getFile: async () => selected } as FileSystemFileHandle;
	const spec = { machine: "proof-cache", size: 65536, segment: 192 << 10 };
	const first = await openFileLayer(home, { ...spec, create: true }, handle, {});
	const patch = new Uint8Array(4096).fill(19);
	await first.write(4096, [patch]);
	await first.flush();
	await first.stop();

	const damageCache = async () => {
		const f = await home.top.open("base-checks-1", false);
		try {
			f.truncate(7);
			f.flush();
		} finally {
			f.close();
		}
	};
	await damageCache();
	selected = b;
	await assert.rejects(openFileLayer(home, spec, handle, {}), { name: "OtherBaseError" });
	selected = a;
	const repaired = await openFileLayer(home, spec, handle, {});
	try {
		const bytes = new Uint8Array(8192);
		await repaired.read(0, [bytes]);
		assert.ok(bytes.subarray(0, 4096).every((v) => v === 1));
		assert.deepEqual(bytes.subarray(4096), patch);
		assert.ok(await home.top.size("base-checks-1") > 7);
	} finally {
		repaired.close();
	}
});
